//! Os pulls de um log em paralelo (só fora do navegador). Quem chamou lê o log uma vez, em ordem, e só
//! procura onde cada pull começa e termina. Cada pull é analisado por uma thread, em ordem; as threads
//! sem pull adiantam a leitura dos que estão em andamento, em blocos já quebrados em campos. Nada passa
//! de um pull para o outro além das marcas de chão, que vão prontas no `Job`.

use crate::analysis::{feed_fields, FinishedPull, PullBuilder};
use crate::data::GameData;
use crate::markers::WorldMarkers;
use crate::report::{LogReport, WorldMarker};
use crate::rules::RuleBook;
use crate::timestamp::{parse_timestamp, tz_offset_hours, Clock};
use crate::tokenizer::{split_fields, split_timestamp};
use crate::{close_pull, current_year, log_report, Checkpoints, Closing, Header};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, VecDeque};
use std::fs::File;
#[cfg(test)]
use std::io::BufReader;
use std::io::{self, Read, Seek, SeekFrom};
use std::ops::ControlFlow;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Threads ao todo, contando a que lê o log.
const MAX_THREADS: usize = 8;
/// Pulls ao mesmo tempo (cada um guarda o próprio estado e até duas fotos dele).
const MAX_PULLS: usize = 4;
/// Log menor que isto não compensa.
const MIN_BYTES: u64 = 32 << 20;
/// De quantos em quantos bytes um pull diz até onde foi.
const TELL_BYTES: u64 = 1 << 20;
/// Tamanho de um bloco e quantos blocos de um pull podem estar prontos à frente de quem o analisa.
const BLOCK: u64 = 256 << 10;
const AHEAD: usize = 6;
const WAIT: Duration = Duration::from_millis(50);
/// Pedaço do log que quem procura os pulls lê por vez (cabe no cache do processador).
const SCAN_BYTES: usize = 256 << 10;

/// Threads além da que chama (0 = análise em série): dois terços dos núcleos lógicos, o resto fica para
/// o jogo e a tela.
pub(crate) fn extra_threads(total: u64) -> usize {
    // a calibração dos fantasmas numera os arquivos pela ordem em que os pulls terminam
    if total < MIN_BYTES || std::env::var_os("WIPE_GAZE_DUMP").is_some() {
        return 0;
    }
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    (cores * 2 / 3).max(cores.min(3)).min(MAX_THREADS) - 1
}

type Outcome = std::thread::Result<io::Result<FinishedPull>>;

struct Job {
    id: usize,
    /// byte do `ENCOUNTER_START`, fim das linhas do pull e fim dele (com o `ENCOUNTER_END`, se houver)
    start: u64,
    body_end: u64,
    end: u64,
    /// campos e instante do `ENCOUNTER_END`
    closing: Option<(Vec<String>, i64)>,
    markers: Vec<WorldMarker>,
    /// onde o leitor chegou ao fim do log no meio de uma linha do pull (o log estava crescendo)
    cuts: Vec<u64>,
    /// bytes do pull já analisados
    read: AtomicU64,
    result: Mutex<Option<Outcome>>,
}

/// O primeiro `c` de `b`, 64 bytes por vez.
#[inline]
fn find_byte(b: &[u8], c: u8) -> Option<usize> {
    #[cfg(target_arch = "x86_64")]
    let skip = {
        use std::arch::x86_64::{_mm_cmpeq_epi8, _mm_loadu_si128, _mm_movemask_epi8, _mm_or_si128, _mm_set1_epi8};
        let mut skip = 0;
        for block in b.as_chunks::<64>().0 {
            // SAFETY: todo x86_64 tem SSE2, e as quatro leituras de 16 bytes cabem no bloco
            let any = unsafe {
                let is = |k: usize| _mm_cmpeq_epi8(_mm_loadu_si128(block.as_ptr().add(k * 16).cast()), _mm_set1_epi8(c as i8));
                let (w, x, y, z) = (is(0), is(1), is(2), is(3));
                if _mm_movemask_epi8(_mm_or_si128(_mm_or_si128(w, x), _mm_or_si128(y, z))) == 0 {
                    0
                } else {
                    let bits = |m, k: usize| u64::from(_mm_movemask_epi8(m) as u32) << (k * 16);
                    bits(w, 0) | bits(x, 1) | bits(y, 2) | bits(z, 3)
                }
            };
            if any != 0 {
                return Some(skip + any.trailing_zeros() as usize);
            }
            skip += 64;
        }
        skip
    };
    #[cfg(not(target_arch = "x86_64"))]
    let skip = 0;
    b[skip..].iter().position(|&x| x == c).map(|i| skip + i)
}

/// O primeiro byte do evento, se os dois espaços depois do timestamp estão nos primeiros 32 bytes
/// (em toda linha normal estão). `None`: só o `split_timestamp` sabe.
#[inline]
fn event_byte(line: &[u8]) -> Option<u8> {
    const SPACES: u128 = u128::from_le_bytes([b' '; 16]);
    const LOW: u128 = u128::from_le_bytes([0x7F; 16]);
    // bit alto de cada byte que é espaço
    let spaces = |b: [u8; 16]| {
        let x = u128::from_le_bytes(b) ^ SPACES;
        !(((x & LOW) + LOW) | x | LOW)
    };
    let head = line.first_chunk::<32>()?;
    let a = spaces(*head.first_chunk()?);
    let b = spaces(*head.last_chunk()?);
    let (pair_a, pair_b) = (a & (a >> 8 | b << 120), b & (b >> 8));
    let at = match (pair_a, pair_b) {
        (0, 0) => return None,
        (0, m) => 16 + m.trailing_zeros() as usize / 8,
        (m, _) => m.trailing_zeros() as usize / 8,
    };
    line.get(at + 2).copied()
}

/// As linhas de um leitor, em bytes e sem copiar: o `read_until` direto do que foi lido.
struct RawLines<R> {
    source: R,
    buf: Vec<u8>,
    /// o que já foi lido e ainda não saiu: `buf[from..to]`
    from: usize,
    to: usize,
}

impl<R: Read> RawLines<R> {
    fn new(source: R, bytes: usize) -> Self {
        RawLines { source, buf: vec![0; bytes], from: 0, to: 0 }
    }

    fn into_source(self) -> R {
        self.source
    }

    /// A próxima linha, com o `\n`. Sem ele, o log acabou nela; vazia, não há mais nenhuma.
    fn next(&mut self) -> io::Result<&[u8]> {
        // desta linha, o que já foi olhado
        let mut seen = 0;
        loop {
            let start = self.from;
            if let Some(i) = find_byte(&self.buf[start + seen..self.to], b'\n') {
                self.from = start + seen + i + 1;
                return Ok(&self.buf[start..self.from]);
            }
            seen = self.to - start;
            self.buf.copy_within(start..self.to, 0);
            (self.from, self.to) = (0, seen);
            if self.to == self.buf.len() {
                self.buf.resize(self.buf.len() * 2, 0);
            }
            match self.source.read(&mut self.buf[self.to..]) {
                Ok(0) => {
                    self.from = self.to;
                    return Ok(&self.buf[..self.to]);
                }
                Ok(n) => self.to += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Uma linha com horário: bytes dela no log, horário e evento no texto do bloco, onde acabam os campos.
struct Line {
    from: u64,
    to: u64,
    t: i64,
    stamp: (u32, u32),
    rest: u32,
    fields_end: usize,
}

/// Linhas seguidas de um pull, já quebradas em campos (posições em `text`).
#[derive(Default)]
struct Block {
    text: String,
    lines: Vec<Line>,
    fields: Vec<(u32, u32)>,
}

/// O log aberto uma vez e lido por posição: cada leitor tem o seu lugar no mesmo arquivo. Abrir o caminho de
/// novo por thread poderia pegar outro arquivo, se o log for trocado nesse instante.
struct LogAt {
    file: Arc<File>,
    at: u64,
}

impl Read for LogAt {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        #[cfg(unix)]
        let n = std::os::unix::fs::FileExt::read_at(&*self.file, out, self.at)?;
        // move também o cursor do arquivo, que aqui ninguém usa
        #[cfg(windows)]
        let n = std::os::windows::fs::FileExt::seek_read(&*self.file, out, self.at)?;
        self.at += n as u64;
        Ok(n)
    }
}

impl Seek for LogAt {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
            SeekFrom::End(n) => self.file.metadata()?.len().checked_add_signed(n),
        };
        self.at = at.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}

fn read_at<R: Read + Seek>(source: &mut R, at: u64, out: &mut [u8]) -> io::Result<()> {
    source.seek(SeekFrom::Start(at))?;
    source.read_exact(out)
}

impl Block {
    /// As linhas que começam em `from..to` de um trecho que vai de `start` a `end` (`start` é começo de
    /// linha). A última pode passar de `to`; a que já vinha de antes de `from` é do bloco anterior.
    fn load<R: Read + Seek>(&mut self, source: &mut R, (start, end): (u64, u64), (from, to): (u64, u64), default_year: i32) -> io::Result<()> {
        self.lines.clear();
        self.fields.clear();
        let mut raw = std::mem::take(&mut self.text).into_bytes();
        raw.clear();
        // o byte de antes diz se uma linha começa em `from`
        let base = if from == start { from } else { from - 1 };
        raw.resize((to - base) as usize, 0);
        read_at(source, base, &mut raw)?;
        let skip = if from == start {
            0
        } else {
            match raw.iter().position(|&b| b == b'\n') {
                Some(i) => i + 1,
                None => return Ok(()),
            }
        };
        if skip == raw.len() {
            return Ok(());
        }
        // termina a última linha
        let mut at = to;
        while raw.last() != Some(&b'\n') && at < end {
            let had = raw.len();
            let more = (end - at).min(4096) as usize;
            raw.resize(had + more, 0);
            read_at(source, at, &mut raw[had..])?;
            at += more as u64;
            if let Some(i) = raw[had..].iter().position(|&b| b == b'\n') {
                raw.truncate(had + i + 1);
            }
        }
        raw.drain(..skip);
        let mut at = base + skip as u64;
        let mut tmp: Vec<&str> = Vec::with_capacity(64);
        let mut clock = Clock::new(default_year);
        match String::from_utf8(raw) {
            Ok(text) => {
                for line in text.split_inclusive('\n') {
                    let from = at;
                    at += line.len() as u64;
                    add_line(&mut self.lines, &mut self.fields, &mut tmp, &text, line, (from, at), &mut clock);
                }
                drop(tmp);
                self.text = text;
            }
            // UTF-8 quebrado: cada linha convertida sozinha, como na leitura em série
            Err(e) => {
                let raw = e.into_bytes();
                let mut text = String::with_capacity(raw.len() + 64);
                let mut spans = Vec::new();
                for line in raw.split_inclusive(|&b| b == b'\n') {
                    let had = text.len();
                    text.push_str(&String::from_utf8_lossy(line));
                    spans.push((had, at, at + line.len() as u64));
                    at += line.len() as u64;
                }
                for (i, &(had, from, to)) in spans.iter().enumerate() {
                    let line = &text[had..spans.get(i + 1).map_or(text.len(), |s| s.0)];
                    add_line(&mut self.lines, &mut self.fields, &mut tmp, &text, line, (from, to), &mut clock);
                }
                drop(tmp);
                self.text = text;
            }
        }
        Ok(())
    }
}

/// Guarda `line` (um pedaço de `text`), se ela tem horário.
fn add_line<'a>(lines: &mut Vec<Line>, fields: &mut Vec<(u32, u32)>, tmp: &mut Vec<&'a str>, text: &'a str, line: &'a str, (from, to): (u64, u64), clock: &mut Clock) {
    let Some((ts, rest, t)) = clock.split(line) else { return };
    let base = text.as_ptr() as usize;
    let span = |s: &str| {
        let i = s.as_ptr() as usize - base;
        (i as u32, (i + s.len()) as u32)
    };
    feed_fields(rest, tmp);
    fields.extend(tmp.iter().map(|s| span(s)));
    lines.push(Line { from, to, t, stamp: span(ts), rest: span(rest).0, fields_end: fields.len() });
}

/// Uma linha como quem analisa a recebe.
struct Fed<'a> {
    from: u64,
    to: u64,
    t: i64,
    stamp: &'a str,
    rest: &'a str,
}

/// Blocos adiantados de um trecho do log que alguém está analisando em ordem.
struct Feed {
    start: u64,
    end: u64,
    default_year: i32,
    slots: Mutex<Slots>,
    ready: Condvar,
}

#[derive(Default)]
struct Slots {
    /// próximo bloco de quem analisa, e quantos já foram pegos por alguém
    next: u64,
    taken: u64,
    /// os pegos por quem ajuda, a partir de `next` (`None` = ainda lendo)
    done: VecDeque<Option<io::Result<Block>>>,
    closed: bool,
}

impl Feed {
    fn new(start: u64, end: u64, default_year: i32) -> Self {
        Feed { start, end, default_year, slots: Mutex::default(), ready: Condvar::new() }
    }

    fn blocks(&self) -> u64 {
        (self.end - self.start).div_ceil(BLOCK)
    }

    fn load<R: Read + Seek>(&self, i: u64, source: &mut R, block: &mut Block) -> io::Result<()> {
        let from = self.start + i * BLOCK;
        block.load(source, (self.start, self.end), (from, (from + BLOCK).min(self.end)), self.default_year)
    }

    /// Bytes que faltam analisar, se há um bloco para adiantar.
    fn wants_help(&self) -> Option<u64> {
        let s = lock(&self.slots);
        (!s.closed && s.taken < self.blocks() && s.done.len() < AHEAD).then(|| self.end - self.start - s.next * BLOCK)
    }

    fn take(&self) -> Option<u64> {
        let mut s = lock(&self.slots);
        if s.closed || s.taken >= self.blocks() || s.done.len() >= AHEAD {
            return None;
        }
        s.taken += 1;
        s.done.push_back(None);
        Some(s.taken - 1)
    }

    /// Lê o bloco `i` para quem analisa. Um erro ou panic aqui não vale: ele lê o bloco de novo.
    fn help<R: Read + Seek>(&self, i: u64, source: &mut R, mut block: Block) {
        let read = catch_unwind(AssertUnwindSafe(|| self.load(i, source, &mut block).map(|()| block)));
        let mut s = lock(&self.slots);
        let k = i.wrapping_sub(s.next) as usize;
        if let Some(slot) = s.done.get_mut(k) {
            *slot = Some(read.unwrap_or_else(|_| Err(io::ErrorKind::Other.into())));
        }
        self.ready.notify_all();
    }

    /// O próximo bloco; o que ninguém pegou é lido aqui.
    fn next<R: Read + Seek>(&self, source: &mut R, shared: &Shared) -> Option<io::Result<Block>> {
        let mut s = lock(&self.slots);
        let i = s.next;
        if i >= self.blocks() {
            return None;
        }
        let helped = if s.done.is_empty() {
            s.taken += 1;
            None
        } else {
            while matches!(s.done.front(), Some(None)) {
                s = self.ready.wait(s).unwrap_or_else(|e| e.into_inner());
            }
            s.done.pop_front().flatten().and_then(Result::ok)
        };
        s.next += 1;
        drop(s);
        shared.wake();
        Some(match helped {
            Some(block) => Ok(block),
            None => {
                let mut block = shared.spare();
                self.load(i, source, &mut block).map(|()| block)
            }
        })
    }
}

/// Chama `each(linha, campos)` para as linhas de `start..end`, em ordem, até ele parar.
fn each_line<R: Read + Seek>(shared: &Shared, source: &mut R, start: u64, end: u64, default_year: i32, mut each: impl FnMut(&Fed, &[&str]) -> ControlFlow<()>) -> io::Result<()> {
    let open = shared.open(Feed::new(start, end, default_year));
    while let Some(block) = open.0.next(source, shared) {
        let block = block?;
        let text = block.text.as_str();
        let mut f: Vec<&str> = Vec::with_capacity(64);
        let mut first = 0;
        for l in &block.lines {
            f.clear();
            // SAFETY: `add_line` tirou cada par de um pedaço deste mesmo texto, que não muda depois do `load`
            f.extend(block.fields[first..l.fields_end].iter().map(|&(a, b)| {
                debug_assert!(text.get(a as usize..b as usize).is_some());
                unsafe { text.get_unchecked(a as usize..b as usize) }
            }));
            first = l.fields_end;
            let line = Fed { from: l.from, to: l.to, t: l.t, stamp: &text[l.stamp.0 as usize..l.stamp.1 as usize], rest: &text[l.rest as usize..] };
            if each(&line, &f).is_break() {
                return Ok(());
            }
        }
        drop(f);
        shared.recycle(block);
    }
    Ok(())
}

/// Um pull à espera: o maior sai primeiro; entre iguais, o que começou antes.
struct Waiting(Arc<Job>);

impl Waiting {
    fn rank(&self) -> (u64, Reverse<usize>) {
        (self.0.end - self.0.start, Reverse(self.0.id))
    }
}

impl Ord for Waiting {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.rank().cmp(&other.rank())
    }
}

impl PartialOrd for Waiting {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Waiting {
    fn eq(&self, other: &Self) -> bool {
        self.rank() == other.rank()
    }
}

impl Eq for Waiting {}

#[derive(Default)]
struct Queue {
    /// pulls à espera
    jobs: BinaryHeap<Waiting>,
    /// trechos sendo analisados
    feeds: Vec<Arc<Feed>>,
    /// pulls em andamento
    running: usize,
    closed: bool,
}

#[derive(Default)]
struct Shared {
    /// pulls ao mesmo tempo
    pulls: usize,
    queue: Mutex<Queue>,
    change: Condvar,
    spare: Mutex<Vec<Block>>,
}

enum Task {
    Pull(Arc<Job>),
    Block(Arc<Feed>, u64),
    /// nada por agora (só com `wait`)
    Nothing,
    Done,
}

impl Shared {
    fn push(&self, job: Arc<Job>) {
        lock(&self.queue).jobs.push(Waiting(job));
        self.change.notify_all();
    }

    /// O que fazer agora: o maior pull que espera ou, sem vaga para mais um, um bloco do pull em
    /// andamento que mais falta. Espera enquanto pode aparecer trabalho (no máximo `wait`).
    fn next(&self, wait: Option<Duration>) -> Task {
        let mut q = lock(&self.queue);
        loop {
            if q.running < self.pulls {
                if let Some(Waiting(job)) = q.jobs.pop() {
                    q.running += 1;
                    return Task::Pull(job);
                }
            }
            let behind = q.feeds.iter().filter_map(|f| Some((f.wants_help()?, f))).max_by_key(|(left, _)| *left);
            if let Some((feed, i)) = behind.and_then(|(_, f)| Some((f.clone(), f.take()?))) {
                return Task::Block(feed, i);
            }
            if q.closed && q.jobs.is_empty() && q.running == 0 {
                return Task::Done;
            }
            q = match wait {
                None => self.change.wait(q).unwrap_or_else(|e| e.into_inner()),
                Some(d) => {
                    let (q, over) = self.change.wait_timeout(q, d).unwrap_or_else(|e| e.into_inner());
                    if over.timed_out() {
                        return Task::Nothing;
                    }
                    q
                }
            };
        }
    }

    fn open(&self, feed: Feed) -> Open<'_> {
        let feed = Arc::new(feed);
        lock(&self.queue).feeds.push(feed.clone());
        self.change.notify_all();
        Open(feed, self)
    }

    /// Abriu lugar para adiantar mais um bloco.
    fn wake(&self) {
        // com a fila presa: quem vai dormir não perde o aviso entre olhar e dormir
        let _queue = lock(&self.queue);
        self.change.notify_one();
    }

    fn spare(&self) -> Block {
        lock(&self.spare).pop().unwrap_or_default()
    }

    fn recycle(&self, block: Block) {
        let mut spare = lock(&self.spare);
        if spare.len() < 2 * MAX_THREADS {
            spare.push(block);
        }
    }

    fn close(&self) {
        lock(&self.queue).closed = true;
        self.change.notify_all();
    }
}

/// Um trecho aberto para ajuda; sai da lista também num erro ou panic.
struct Open<'a>(Arc<Feed>, &'a Shared);

impl Drop for Open<'_> {
    fn drop(&mut self) {
        lock(&self.0.slots).closed = true;
        lock(&self.1.queue).feeds.retain(|f| !Arc::ptr_eq(f, &self.0));
    }
}

/// Erro ou panic em quem lê: as threads não podem ficar esperando mais pulls.
struct CloseOnDrop<'a>(&'a Shared);

impl Drop for CloseOnDrop<'_> {
    fn drop(&mut self) {
        lock(&self.0.queue).jobs.clear();
        self.0.close();
    }
}

struct Plan<'a> {
    book: &'a RuleBook,
    default_year: i32,
    death_cutoff: u32,
}

pub(crate) fn analyze(file: File, total: u64, book: &RuleBook, death_cutoff: u32, extra: usize, progress: impl FnMut(u64, u64)) -> io::Result<LogReport> {
    let file = Arc::new(file);
    let reader = || LogAt { file: file.clone(), at: 0 };
    analyze_with(reader(), (0..extra).map(|_| reader()).collect(), total, book, death_cutoff, progress)
}

/// `source`: quem lê em ordem; `files`: um leitor por thread a mais.
fn analyze_with<R: Read + Seek, H: Read + Seek + Send>(source: R, files: Vec<H>, total: u64, book: &RuleBook, death_cutoff: u32, progress: impl FnMut(u64, u64)) -> io::Result<LogReport> {
    let started = Instant::now();
    let shared = Shared { pulls: (files.len() + 1).min(MAX_PULLS), ..Default::default() };
    let (plan, shared) = (&Plan { book, default_year: current_year(), death_cutoff }, &shared);
    let (header, finished) = std::thread::scope(|scope| {
        let _close = CloseOnDrop(shared);
        for mut file in files {
            // sem thread (limite do sistema), quem lê analisa tudo
            let _ = std::thread::Builder::new().name("wipe-pulls".into()).spawn_scoped(scope, move || loop {
                match shared.next(None) {
                    Task::Pull(job) => work(shared, &job, &mut file, plan, &mut || {}),
                    Task::Block(feed, i) => feed.help(i, &mut file, shared.spare()),
                    Task::Nothing => {}
                    Task::Done => break,
                }
            });
        }
        read_all(source, total, plan, shared, progress)
    })?;
    Ok(log_report(header, finished, started, book, death_cutoff))
}

fn work<R: Read + Seek>(shared: &Shared, job: &Job, reader: &mut R, plan: &Plan, tell: &mut dyn FnMut()) {
    let outcome = catch_unwind(AssertUnwindSafe(|| run(shared, job, reader, plan, tell)));
    *lock(&job.result) = Some(outcome);
    // com a fila presa: quem espera não perde o aviso entre olhar e dormir
    let mut queue = lock(&shared.queue);
    queue.running = queue.running.saturating_sub(1);
    shared.change.notify_all();
}

fn run<R: Read + Seek>(shared: &Shared, job: &Job, reader: &mut R, plan: &Plan, tell: &mut dyn FnMut()) -> io::Result<FinishedPull> {
    let data = GameData::shared();
    let mut current: Option<PullBuilder> = None;
    let mut saved = Checkpoints::default();
    let mut told = 0u64;
    let mut wrong = false;
    // o leitor já viu o fim: num kill o corte de mortes não vale, e assim ele não é relido (salvo com uma
    // linha vista em duas partes: a releitura a veria inteira)
    let kill = job.cuts.is_empty() && job.closing.as_ref().is_some_and(|(f, _)| f.get(5).is_some_and(|v| v == "1"));
    let mut uncut = false;
    let mut each = |line: &Fed, f: &[&str]| {
        let read = line.to - job.start;
        // a cada linha: se ela der panic, o progresso vai até ela, como na série
        job.read.store(read, Ordering::Relaxed);
        if read - told >= TELL_BYTES {
            told = read;
            tell();
        }
        match current.as_mut() {
            None if wrong || !line.rest.starts_with("ENCOUNTER_START") => {
                wrong = true;
                return ControlFlow::Break(());
            }
            None => {
                saved = Checkpoints::for_start(f[0]);
                // começo que só parece um `ENCOUNTER_START`: a releitura não acharia o pull, fica o corte
                uncut = kill && f[0] == "ENCOUNTER_START";
                saved.off |= uncut || !job.cuts.is_empty();
                let cutoff = if uncut { 0 } else { plan.death_cutoff };
                current = Some(PullBuilder::start(f, line.t, line.stamp, tz_offset_hours(line.stamp), plan.book, cutoff).with_markers(job.markers.clone()));
            }
            Some(b) => {
                saved.before_line(b, line.t, line.from);
                b.feed(f, line.t, data);
            }
        }
        ControlFlow::Continue(())
    };
    // só os bytes que o leitor viu (o log pode estar crescendo), e em duas partes a linha que ele viu em duas
    let mut from = job.start;
    for &to in job.cuts.iter().chain([&job.body_end]) {
        each_line(shared, reader, from, to, plan.default_year, &mut each)?;
        from = to;
    }
    if wrong {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "log changed while reading"));
    }
    // a linha que fecha o pull já passou: o progresso dela vem antes de fechar, como na série
    job.read.store(job.end - job.start, Ordering::Relaxed);
    let mut b = current.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing ENCOUNTER_START at offset"))?;
    if uncut && b.reached(plan.death_cutoff) {
        // a releitura em série fica só com as marcas do começo do pull
        b = b.with_markers(job.markers.clone());
    }
    match &job.closing {
        Some((f, t)) => {
            let f: Vec<&str> = f.iter().map(String::as_str).collect();
            let at = Closing { offset: job.start, markers: &job.markers, id: job.id };
            let mut again = |saved: Checkpoints, cut_at: Option<i64>| reread(shared, job, reader, plan, saved, cut_at, data);
            Ok(close_pull(&mut again, b, saved, &f, *t, &at, data)?.0)
        }
        None => {
            let mut fp = b.finish(None, job.id, data);
            fp.pull.log_offset = Some(job.start);
            Ok(fp)
        }
    }
}

/// O mesmo que `reread_pull`, com os blocos adiantados.
fn reread<R: Read + Seek>(shared: &Shared, job: &Job, reader: &mut R, plan: &Plan, saved: Checkpoints, cut_at: Option<i64>, data: &GameData) -> io::Result<Option<PullBuilder>> {
    let (offset, mut current) = match saved.resume(cut_at) {
        Some((at, b)) => (at, Some(b)),
        None => (job.start, None),
    };
    each_line(shared, reader, offset, job.body_end, plan.default_year, |line, f| {
        match (f[0], current.as_mut()) {
            ("ENCOUNTER_START", None) => {
                let b = PullBuilder::start(f, line.t, line.stamp, tz_offset_hours(line.stamp), plan.book, 0);
                current = Some(match cut_at {
                    Some(at) => b.with_cut_at(at),
                    None => b,
                });
            }
            ("ENCOUNTER_END", _) => return ControlFlow::Break(()),
            (_, Some(b)) => b.feed(f, line.t, data),
            _ => {}
        }
        ControlFlow::Continue(())
    })?;
    Ok(current)
}

/// O progresso: os mesmos valores da análise em série, na mesma ordem, soltos quando tudo o que vem
/// antes no log já foi analisado.
struct Meter<P> {
    points: VecDeque<u64>,
    cuts: Vec<u64>,
    jobs: Vec<Arc<Job>>,
    /// primeiro pull que ainda não terminou
    next: usize,
    /// até aqui o leitor já passou, sem contar o pull que ainda não fechou
    clear: u64,
    total: u64,
    progress: P,
}

impl<P: FnMut(u64, u64)> Meter<P> {
    fn submit(&mut self, shared: &Shared, (start, markers): (u64, Vec<WorldMarker>), body_end: u64, end: u64, closing: Option<(Vec<String>, i64)>) {
        let cuts = self.cuts.iter().copied().filter(|&c| c > start && c < body_end).collect();
        let job = Arc::new(Job { id: self.jobs.len(), start, body_end, end, closing, markers, cuts, read: AtomicU64::new(0), result: Mutex::new(None) });
        self.jobs.push(job.clone());
        shared.push(job);
    }

    fn tell(&mut self) {
        while self.jobs.get(self.next).is_some_and(|j| matches!(&*lock(&j.result), Some(Ok(Ok(_))))) {
            self.next += 1;
        }
        let done = self.jobs.get(self.next).map_or(self.clear, |j| j.start + j.read.load(Ordering::Relaxed));
        self.flush(done);
    }

    fn flush(&mut self, done: u64) {
        while self.points.front().is_some_and(|&p| p <= done) {
            if let Some(p) = self.points.pop_front() {
                (self.progress)(p, self.total);
            }
        }
    }
}

fn read_all<R: Read + Seek, P: FnMut(u64, u64)>(source: R, total: u64, plan: &Plan, shared: &Shared, progress: P) -> io::Result<(Header, Vec<FinishedPull>)> {
    let mut raw = RawLines::new(source, SCAN_BYTES);
    let mut meter = Meter { points: VecDeque::new(), cuts: Vec::new(), jobs: Vec::new(), next: 0, clear: 0, total, progress };
    let mut header = Header::default();
    let mut markers = WorldMarkers::default();
    // pull aberto: onde começou e as marcas no chão
    let mut open: Option<(u64, Vec<WorldMarker>)> = None;
    let (mut bytes_read, mut last_progress) = (0u64, 0u64);
    let step = total / 200 + 1;
    let failed = loop {
        let bytes = match raw.next() {
            Ok([]) => break None,
            Ok(bytes) => bytes,
            Err(e) => break Some(e),
        };
        let line_start = bytes_read;
        bytes_read += bytes.len() as u64;
        // linha sem '\n': o log acabava aqui quando foi lido. Se cresceu desde então, o resto dela vem como outra linha
        if bytes.last() != Some(&b'\n') {
            meter.cuts.push(bytes_read);
        }
        header.lines += 1;
        if bytes_read - last_progress >= step {
            last_progress = bytes_read;
            meter.points.push_back(bytes_read);
            meter.clear = open.as_ref().map_or(bytes_read, |o| o.0);
            meter.tell();
        }
        // ENCOUNTER_*, WORLD_MARKER*, COMBAT_LOG_VERSION (ou entre aspas): as outras nem viram texto
        if !matches!(event_byte(bytes), None | Some(b'E' | b'W' | b'C' | b'"')) {
            continue;
        }
        let line = String::from_utf8_lossy(bytes);
        let Some((ts, rest)) = split_timestamp(&line) else { continue };
        let is_start = rest.starts_with("ENCOUNTER_START");
        if rest.starts_with("WORLD_MARKER") {
            let mut f = Vec::new();
            split_fields(rest, &mut f);
            markers.apply(&f);
        }
        if open.is_none() && !is_start {
            if rest.starts_with("COMBAT_LOG_VERSION") {
                let mut f = Vec::new();
                split_fields(rest, &mut f);
                header.log_version = f.get(1).and_then(|v| v.parse().ok());
                header.advanced_logging = f.iter().position(|v| *v == "ADVANCED_LOG_ENABLED").and_then(|i| f.get(i + 1)) == Some(&"1");
            }
            continue;
        }
        // as linhas do pull ficam para quem o analisa; aqui só interessa onde ele acaba
        if !is_start && !rest.starts_with("ENCOUNTER_END") && !rest.starts_with("\"ENCOUNTER_END\"") {
            continue;
        }
        let Some(t) = parse_timestamp(ts, plan.default_year) else { continue };
        let mut f = Vec::with_capacity(16);
        split_fields(rest, &mut f);
        if is_start {
            if let Some(pull) = open.take() {
                meter.submit(shared, pull, line_start, bytes_read, None);
            }
            open = Some((line_start, markers.snapshot(f.get(5).and_then(|v| v.parse().ok()).unwrap_or(0))));
        } else if f[0] == "ENCOUNTER_END" {
            if let Some(pull) = open.take() {
                let closing = (f.iter().map(|s| s.to_string()).collect(), t);
                meter.submit(shared, pull, line_start, bytes_read, Some(closing));
            }
        }
    };
    if let Some(pull) = open.take().filter(|_| failed.is_none()) {
        meter.submit(shared, pull, bytes_read, bytes_read, None);
    }
    meter.clear = bytes_read;
    shared.close();

    // acabou de ler: ajuda no que falta até o último pull terminar
    let mut source = raw.into_source();
    // um panic do `progress` aqui não é do pull: não pode ficar guardado no resultado dele
    let mut broken = None;
    loop {
        meter.tell();
        match shared.next(Some(WAIT)) {
            Task::Pull(job) => work(shared, &job, &mut source, plan, &mut || {
                if broken.is_none() {
                    broken = catch_unwind(AssertUnwindSafe(|| meter.tell())).err();
                }
            }),
            Task::Block(feed, i) => feed.help(i, &mut source, shared.spare()),
            Task::Nothing => {}
            Task::Done => break,
        }
        if let Some(panic) = broken.take() {
            resume_unwind(panic);
        }
    }
    meter.tell();

    let mut finished = Vec::with_capacity(meter.jobs.len());
    for job in std::mem::take(&mut meter.jobs) {
        let outcome = lock(&job.result).take();
        match outcome {
            Some(Ok(Ok(fp))) => finished.push(fp),
            // o primeiro erro na ordem do log, com o progresso que a análise em série teria dado
            Some(Ok(Err(e))) => {
                meter.flush(job.start + job.read.load(Ordering::Relaxed));
                return Err(e);
            }
            Some(Err(panic)) => {
                meter.flush(job.start + job.read.load(Ordering::Relaxed));
                resume_unwind(panic)
            }
            None => return Err(io::Error::other("pull not analysed")),
        }
    }
    meter.flush(u64::MAX);
    if let Some(e) = failed {
        return Err(e);
    }
    (meter.progress)(total, total);
    Ok((header, finished))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = include_str!("../tests/fixtures/twin-fangs.txt");

    /// Série e paralelo: o mesmo relatório (menos `parse_ms`) e o mesmo progresso.
    fn same(name: &str, log: &[u8]) -> LogReport {
        let path = std::env::temp_dir().join(format!("wipe-parallel-{}-{name}.txt", std::process::id()));
        std::fs::write(&path, log).unwrap();
        let (book, total) = (RuleBook::embedded(), log.len() as u64);
        for cutoff in [0, 1, 4] {
            let (mut a, mut b) = (Vec::new(), Vec::new());
            let mut serial = crate::analyze_reader(io::Cursor::new(log), total, &book, cutoff, |r, t| a.push((r, t))).unwrap();
            let mut parallel = analyze(File::open(&path).unwrap(), total, &book, cutoff, 2, |r, t| b.push((r, t))).unwrap();
            (serial.parse_ms, parallel.parse_ms) = (0, 0);
            assert_eq!(serde_json::to_string(&serial).unwrap(), serde_json::to_string(&parallel).unwrap(), "{name}, {cutoff}");
            assert_eq!(a, b, "{name}, {cutoff}");
        }
        std::fs::remove_file(&path).ok();
        crate::analyze_reader(io::Cursor::new(log), total, &book, 0, |_, _| {}).unwrap()
    }

    #[test]
    fn igual_a_analise_em_serie() {
        same("inteiro", LOG.as_bytes());
        same("repetido", LOG.repeat(6).as_bytes());
        // acaba no meio de uma linha, dentro do último pull
        let last = LOG.rfind("ENCOUNTER_START").unwrap();
        same("cortado", &LOG.as_bytes()[..last + (LOG.len() - last) / 2]);
        // pull sem ENCOUNTER_END: o START seguinte o fecha
        same("sem-fim", LOG.replacen("ENCOUNTER_END", "ENCOUNTER_XXX", 1).as_bytes());
        let mut bad = LOG.as_bytes().to_vec();
        for i in (5_000..bad.len()).step_by(9_973) {
            if bad[i].is_ascii_lowercase() {
                bad[i] = 0xff;
            }
        }
        same("utf8-invalido", &bad);
        same("vazio", b"");
    }

    #[test]
    fn marcas_passam_de_um_pull_para_o_outro() {
        // a instância sai do ENCOUNTER_START
        let at = LOG.find("ENCOUNTER_START").unwrap();
        let start = LOG[at..].lines().next().unwrap();
        let inst = start.rsplit(',').next().unwrap();
        let line_at = |i: usize| LOG[..i].rfind('\n').map_or(0, |n| n + 1);
        let stamp = &LOG[line_at(at)..at];
        let inside = line_at(at) + LOG[line_at(at)..].find('\n').unwrap() + 1;
        let mark = |m: u8| format!("{stamp}WORLD_MARKER_PLACED,{inst},{m},10.5,-3.0\n");
        let log = format!("{}{}{}{}{}", &LOG[..line_at(at)], mark(1), &LOG[line_at(at)..inside], mark(2), &LOG[inside..]);
        let report = same("marcas", log.as_bytes());
        assert_eq!(report.pulls[1].markers.len(), 2, "a marca posta no pull 1 continua no 2");
    }

    /// Lê até `at` e dá erro (o disco que falha no meio do log).
    struct Breaks {
        data: io::Cursor<Vec<u8>>,
        at: u64,
    }

    impl Read for Breaks {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let left = self.at.saturating_sub(self.data.position());
            if left == 0 {
                return Err(io::Error::other("broken"));
            }
            let n = out.len().min(left as usize);
            self.data.read(&mut out[..n])
        }
    }

    impl Seek for Breaks {
        fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
            self.data.seek(to)
        }
    }

    fn temp(name: &str, log: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("wipe-parallel-{}-{name}.txt", std::process::id()));
        std::fs::write(&path, log).unwrap();
        path
    }

    #[test]
    fn erro_de_leitura_como_na_serie() {
        let log = LOG.as_bytes();
        let path = temp("erro", log);
        let (book, total) = (RuleBook::embedded(), log.len() as u64);
        for k in 0..=12 {
            let at = total * k / 13;
            let broken = || Breaks { data: io::Cursor::new(log.to_vec()), at };
            for (cutoff, extra) in [(0, 0), (0, 2), (4, 2)] {
                let (mut a, mut b) = (Vec::new(), Vec::new());
                let serial = crate::analyze_reader(BufReader::with_capacity(1 << 20, broken()), total, &book, cutoff, |r, t| a.push((r, t)));
                let files = (0..extra).map(|_| File::open(&path).unwrap()).collect();
                let parallel = analyze_with(broken(), files, total, &book, cutoff, |r, t| b.push((r, t)));
                assert_eq!(serial.unwrap_err().to_string(), parallel.unwrap_err().to_string());
                assert_eq!(a, b, "byte {at}, corte {cutoff}, {extra} threads");
            }
        }
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn panic_no_progresso_sai_sem_travar() {
        let log = LOG.repeat(6).into_bytes();
        let path = temp("panic", &log);
        let (book, total) = (RuleBook::embedded(), log.len() as u64);
        let mut n = 0;
        analyze(File::open(&path).unwrap(), total, &book, 0, 2, |_, _| n += 1).unwrap();
        for stop in [0, n / 4, n / 2, n - 2, n - 1] {
            for extra in [0, 2] {
                let mut calls = 0;
                let result = catch_unwind(AssertUnwindSafe(|| {
                    analyze(File::open(&path).unwrap(), total, &book, 0, extra, |_, _| {
                        calls += 1;
                        assert!(calls <= stop, "para aqui");
                    })
                }));
                assert!(result.is_err());
                assert_eq!(calls, stop + 1, "depois do panic o progresso não é mais chamado");
            }
        }
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn fotos_dentro_das_threads() {
        // kill com 5 mortes: com corte 4 é relido a partir de uma foto, dentro da thread
        let mut log = LOG.to_string();
        let from = log.match_indices("ENCOUNTER_START").nth(2).unwrap().0;
        for (time, guid) in [("21:15:30", "3D"), ("21:15:31", "3E"), ("21:15:32", "3F"), ("21:17:00", "3D"), ("21:17:01", "3E")] {
            let stamp = format!("9/28/2026 {time}.0000-3");
            let mut at = log[..from].rfind('\n').map_or(0, |n| n + 1);
            while log[at..].split("  ").next().unwrap() < stamp.as_str() {
                at += log[at..].find('\n').unwrap() + 1;
            }
            log.insert_str(at, &format!("{stamp}  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-3209-0A1B2C{guid},\"X\",0x511,0x0,0\n"));
        }
        same("cinco-mortes", log.as_bytes());
    }

    #[test]
    fn kill_com_corte_igual_a_releitura() {
        // kill com 5 mortes e uma marca posta no meio: a releitura em série fica só com as do começo
        let mut log = LOG.to_string();
        let from = log.match_indices("ENCOUNTER_START").nth(2).unwrap().0;
        let inst = log[from..].lines().next().unwrap().rsplit(',').next().unwrap().trim().to_string();
        let mut add = |time: &str, what: String| {
            let stamp = format!("9/28/2026 {time}.0000-3");
            let mut at = log[..from].rfind('\n').map_or(0, |n| n + 1);
            while log[at..].split("  ").next().unwrap() < stamp.as_str() {
                at += log[at..].find('\n').unwrap() + 1;
            }
            log.insert_str(at, &format!("{stamp}  {what}\n"));
        };
        add("21:15:20", format!("WORLD_MARKER_PLACED,{inst},3,10.5,-3.0"));
        for (time, guid) in [("21:15:30", "3D"), ("21:15:31", "3E"), ("21:15:32", "3F"), ("21:17:00", "3D"), ("21:17:01", "3E")] {
            add(time, format!("UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-3209-0A1B2C{guid},\"X\",0x511,0x0,0"));
        }
        // cortes 1 e 4 batidos, 0 desligado
        same("kill-marca", log.as_bytes());
        // o começo do kill só parece um ENCOUNTER_START: fica o corte
        let odd = format!("{}{}", &log[..from], log[from..].replacen("ENCOUNTER_START", "ENCOUNTER_STARTX", 1));
        same("kill-estranho", odd.as_bytes());
    }

    /// Blocos de qualquer tamanho dão as mesmas linhas que a leitura em série.
    #[test]
    fn blocos_partem_o_pull_sem_perder_linha() {
        let mut log = LOG.as_bytes()[..60_000].to_vec();
        for i in (900..log.len()).step_by(4_001) {
            if log[i].is_ascii_lowercase() {
                log[i] = 0xe2;
            }
        }
        let first = log.iter().position(|&b| b == b'\n').unwrap() as u64 + 1;
        for end in [log.len() as u64, 50_001, first + 1] {
            let start = if end == first + 1 { 0 } else { first };
            let mut want = Vec::new();
            let mut at = start;
            for raw in log[start as usize..end as usize].split_inclusive(|&b| b == b'\n') {
                let line = String::from_utf8_lossy(raw);
                let from = at;
                at += raw.len() as u64;
                let Some((ts, rest)) = split_timestamp(&line) else { continue };
                let Some(t) = parse_timestamp(ts, 2026) else { continue };
                let mut f = Vec::new();
                feed_fields(rest, &mut f);
                want.push((from, at, t, ts.to_string(), f.iter().map(|s| s.to_string()).collect::<Vec<_>>()));
            }
            for size in [1, 7, 300, 4_096, 25_000, 1 << 20] {
                let (mut got, mut at) = (Vec::new(), start);
                let mut block = Block::default();
                while at < end {
                    let to = (at + size).min(end);
                    block.load(&mut io::Cursor::new(&log), (start, end), (at, to), 2026).unwrap();
                    let mut first = 0;
                    for l in &block.lines {
                        let f = block.fields[first..l.fields_end].iter().map(|&(a, b)| block.text[a as usize..b as usize].to_string()).collect::<Vec<_>>();
                        first = l.fields_end;
                        got.push((l.from, l.to, l.t, block.text[l.stamp.0 as usize..l.stamp.1 as usize].to_string(), f));
                    }
                    at = to;
                }
                assert!(got == want, "bloco de {size} até {end}");
            }
        }
    }

    #[test]
    fn erro_de_quem_ajuda_nao_conta() {
        let shared = Shared::default();
        let feed = Feed::new(0, LOG.len() as u64, 2026);
        // quem ajuda falha no primeiro bloco e dá panic no segundo; quem analisa lê os dois de novo
        let i = feed.take().unwrap();
        feed.help(i, &mut Breaks { data: io::Cursor::new(LOG.as_bytes().to_vec()), at: 10 }, Block::default());
        if let Some(i) = feed.take() {
            feed.help(i, &mut Boom { data: io::Cursor::new(LOG.as_bytes().to_vec()), at: 0 }, Block::default());
        }
        let (mut lines, mut source) = (0, io::Cursor::new(LOG));
        while let Some(block) = feed.next(&mut source, &shared) {
            lines += block.unwrap().lines.len();
        }
        assert_eq!(lines, LOG.lines().filter(|l| split_timestamp(l).is_some_and(|(ts, _)| parse_timestamp(ts, 2026).is_some())).count());
    }

    /// Chega uma vez ao fim do arquivo em `at`; depois o log cresceu.
    struct Grows {
        data: io::Cursor<Vec<u8>>,
        at: u64,
        paused: bool,
    }

    impl Read for Grows {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if self.paused {
                return self.data.read(out);
            }
            let left = self.at.saturating_sub(self.data.position());
            if left == 0 {
                self.paused = true;
                return Ok(0);
            }
            let n = out.len().min(left as usize);
            self.data.read(&mut out[..n])
        }
    }

    impl Seek for Grows {
        fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
            self.data.seek(to)
        }
    }

    #[test]
    fn log_que_cresce_no_meio_de_uma_linha() {
        let start = LOG.find("ENCOUNTER_START").unwrap();
        let hit = start + LOG[start..].find("SPELL_DAMAGE").unwrap();
        let line = |at: usize| LOG[..at].rfind('\n').map_or(0, |i| i + 1) as u64;
        let end = LOG.find("ENCOUNTER_END").unwrap();
        let path = temp("cresce", LOG.as_bytes());
        let book = RuleBook::embedded();
        // no meio de um dano, do começo do pull, do fim dele e logo depois do horário
        for at in [line(hit) + 165, start as u64 + 20, end as u64 + 16, line(hit) + 22] {
            let grows = || Grows { data: io::Cursor::new(LOG.as_bytes().to_vec()), at, paused: false };
            for extra in [0, 2] {
                let (mut a, mut b) = (Vec::new(), Vec::new());
                let mut serial = crate::analyze_reader(BufReader::with_capacity(1 << 20, grows()), at, &book, 0, |r, t| a.push((r, t))).unwrap();
                let files = (0..extra).map(|_| File::open(&path).unwrap()).collect();
                let mut parallel = analyze_with(grows(), files, at, &book, 0, |r, t| b.push((r, t))).unwrap();
                // como no original: depois da meia linha vem o resto dela, como outra linha, e tudo que cresceu
                assert_eq!(serial.lines as usize, LOG.lines().count() + 1, "{at}");
                (serial.parse_ms, parallel.parse_ms) = (0, 0);
                assert_eq!(serde_json::to_string(&serial).unwrap(), serde_json::to_string(&parallel).unwrap(), "{at} {extra}");
                assert_eq!(a, b, "{at} {extra}");
            }
        }
        std::fs::remove_file(&path).ok();
    }

    /// O log cresce no meio de uma linha de um kill que bateu o corte: a releitura vê a linha inteira.
    #[test]
    fn kill_que_cresce_no_meio_de_uma_linha() {
        let mut log = LOG.to_string();
        let from = log.match_indices("ENCOUNTER_START").nth(2).unwrap().0;
        for (time, guid) in [("21:15:30", "3D"), ("21:15:31", "3E"), ("21:15:32", "3F"), ("21:17:00", "3D"), ("21:17:01", "3E")] {
            let stamp = format!("9/28/2026 {time}.0000-3");
            let mut at = log[..from].rfind('\n').map_or(0, |n| n + 1);
            while log[at..].split("  ").next().unwrap() < stamp.as_str() {
                at += log[at..].find('\n').unwrap() + 1;
            }
            log.insert_str(at, &format!("{stamp}  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-3209-0A1B2C{guid},\"X\",0x511,0x0,0\n"));
        }
        let path = temp("cresce-kill", log.as_bytes());
        let book = RuleBook::embedded();
        // o log acabava no fim dos bytes que o leitor viu primeiro
        for hit in log[from..].match_indices("SPELL_DAMAGE").map(|(i, _)| from + i).step_by(97) {
            let at = hit as u64 + 90;
            let grows = || Grows { data: io::Cursor::new(log.as_bytes().to_vec()), at, paused: false };
            let (mut a, mut b) = (Vec::new(), Vec::new());
            let mut serial = crate::analyze_reader(BufReader::with_capacity(1 << 20, grows()), at, &book, 4, |r, t| a.push((r, t))).unwrap();
            let files = (0..2).map(|_| File::open(&path).unwrap()).collect();
            let mut parallel = analyze_with(grows(), files, at, &book, 4, |r, t| b.push((r, t))).unwrap();
            (serial.parse_ms, parallel.parse_ms) = (0, 0);
            assert!(serde_json::to_string(&serial).unwrap() == serde_json::to_string(&parallel).unwrap(), "{at}");
            assert_eq!(a, b, "{at}");
        }
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn ultima_linha_sem_quebra() {
        let whole = LOG.trim_end();
        // o log inteiro (acaba num kill) e só até o fim do pull 1 (wipe: relido no fim do arquivo)
        let end = whole.find("ENCOUNTER_END").unwrap();
        let first = whole[..end + whole[end..].find('\n').unwrap()].trim_end();
        for cut in [whole, first] {
            let mut a = same("sem-quebra", cut.as_bytes());
            let mut b = same("com-quebra", format!("{cut}\n").as_bytes());
            (a.parse_ms, b.parse_ms) = (0, 0);
            assert_eq!(serde_json::to_value(&a).unwrap(), serde_json::to_value(&b).unwrap());
        }
    }

    #[test]
    fn outro_arquivo_no_lugar_do_log_nao_vira_pull() {
        let start = LOG[..LOG.find("ENCOUNTER_START").unwrap()].rfind('\n').unwrap() as u64 + 1;
        let end = LOG[..LOG.find("ENCOUNTER_END").unwrap()].rfind('\n').unwrap() as u64 + 1;
        let other = LOG.replace("ENCOUNTER_START", "SOMETHING_ELSE_");
        assert_eq!(other.len(), LOG.len());
        let book = RuleBook::embedded();
        let plan = Plan { book: &book, default_year: 2026, death_cutoff: 0 };
        let job = Job { id: 0, start, body_end: end, end, closing: None, markers: Vec::new(), cuts: Vec::new(), read: AtomicU64::new(0), result: Mutex::new(None) };
        let mut reader = BufReader::new(io::Cursor::new(other.into_bytes()));
        assert!(run(&Shared::default(), &job, &mut reader, &plan, &mut || {}).is_err());
    }

    struct Boom {
        data: io::Cursor<Vec<u8>>,
        at: u64,
    }

    impl Read for Boom {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let left = self.at.saturating_sub(self.data.position());
            assert!(left > 0, "boom");
            let n = out.len().min(left as usize);
            self.data.read(&mut out[..n])
        }
    }

    impl Seek for Boom {
        fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
            self.data.seek(to)
        }
    }

    #[test]
    fn panic_ao_ler_nao_trava() {
        let log = LOG.repeat(6).into_bytes();
        let (book, total) = (RuleBook::embedded(), log.len() as u64);
        // no leitor em ordem
        let path = temp("boom", &log);
        let files = (0..2).map(|_| File::open(&path).unwrap()).collect();
        let source = Boom { data: io::Cursor::new(log.clone()), at: total / 2 };
        assert!(catch_unwind(AssertUnwindSafe(|| analyze_with(source, files, total, &book, 0, |_, _| {}))).is_err());
        std::fs::remove_file(&path).ok();
        // dentro de um pull: fica no resultado dele e nenhum lock envenena
        let plan = Plan { book: &book, default_year: 2026, death_cutoff: 0 };
        let shared = Shared::default();
        let job = Job { id: 0, start: 0, body_end: 10, end: 10, closing: None, markers: Vec::new(), cuts: Vec::new(), read: AtomicU64::new(0), result: Mutex::new(None) };
        work(&shared, &job, &mut BufReader::new(Boom { data: io::Cursor::new(log), at: 0 }), &plan, &mut || {});
        assert!(matches!(&*job.result.lock().unwrap(), Some(Err(_))));
        assert!(shared.queue.lock().is_ok());
    }

    #[test]
    fn analyze_file_acima_do_limite() {
        // linhas fora de pull até passar de MIN_BYTES, entre duas cópias do log
        let stamp = LOG.split("  ").next().unwrap();
        let filler = format!("{stamp}  SPELL_DAMAGE,{}\n", "x".repeat(1000));
        let log = format!("{LOG}{}{LOG}", filler.repeat(MIN_BYTES as usize / filler.len() + 1));
        let path = temp("grande", log.as_bytes());
        let total = log.len() as u64;
        for cutoff in [0, 4] {
            let (mut a, mut b) = (Vec::new(), Vec::new());
            let opts = crate::AnalyzeOptions { death_cutoff: cutoff, ..Default::default() };
            let mut parallel = crate::analyze_file(&path, &opts, |r, t| b.push((r, t))).unwrap();
            let mut serial = crate::analyze_reader(io::Cursor::new(log.as_bytes()), total, &RuleBook::embedded(), cutoff, |r, t| a.push((r, t))).unwrap();
            serial.file = path.display().to_string();
            for p in &mut serial.pulls {
                p.log_file = Some(serial.file.clone());
            }
            (serial.parse_ms, parallel.parse_ms) = (0, 0);
            assert_eq!(serde_json::to_string(&serial).unwrap(), serde_json::to_string(&parallel).unwrap(), "{cutoff}");
            assert_eq!(a, b, "{cutoff}");
        }
        std::fs::remove_file(&path).ok();
    }
}

#[cfg(test)]
mod raw_lines {
    use super::*;
    use std::io::BufRead;

    /// sorteio fixo (xorshift)
    fn dice(mut x: u64) -> impl FnMut(usize) -> usize {
        move |n| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 33) as usize % n
        }
    }

    /// Entrega no máximo `step(...)` bytes por vez, às vezes interrompido.
    struct Bits<F>(io::Cursor<Vec<u8>>, F);
    impl<F: FnMut(usize) -> usize> Read for Bits<F> {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if self.1(5) == 0 {
                return Err(io::ErrorKind::Interrupted.into());
            }
            let n = (1 + self.1(90)).min(out.len());
            self.0.read(&mut out[..n])
        }
    }

    #[test]
    fn linhas_iguais_ao_read_until() {
        let mut n = dice(0x9E37_79B9_7F4A_7C15);
        for round in 0..4_000u64 {
            let mut data = Vec::new();
            for _ in 0..n(12) {
                data.extend((0..n(200)).map(|_| [b'a', b' ', b',', 0x0A ^ 0x80, 0x0B, 0xC3, 0xFF, b'\r'][n(8)]));
                data.extend(vec![b'\n'; n(3)]);
            }
            let mut slow = io::Cursor::new(data.clone());
            let mut fast = RawLines::new(Bits(io::Cursor::new(data), dice(round + 1)), 1 + n(300));
            loop {
                let mut want = Vec::new();
                slow.read_until(b'\n', &mut want).unwrap();
                assert_eq!(fast.next().unwrap(), want);
                if want.is_empty() {
                    break;
                }
            }
        }
    }

    #[test]
    fn primeiro_byte_do_evento() {
        let mut n = dice(77);
        let bits: [&[u8]; 14] = [b" ", b" ", b"  ", b"9/28/2026", b"21:03:11.1234-3", b"ENCOUNTER_START", b"WORLD_MARKER_PLACED", b"\"ENCOUNTER_END\"", b"x", b"\t", b"\xff", b"\xe6\xbc", b"\xa0", b"\r"];
        let mut known = 0;
        for _ in 0..200_000 {
            let mut line: Vec<u8> = Vec::new();
            for _ in 0..n(12) {
                line.extend_from_slice(bits[n(bits.len())]);
            }
            line.extend_from_slice([&b"\n"[..], b"\r\n", b""][n(3)]);
            let Some(first) = event_byte(&line) else { continue };
            known += 1;
            let text = String::from_utf8_lossy(&line);
            // o que a leitura pula não começa com nada do que ela procura
            if !matches!(first, b'E' | b'W' | b'C' | b'"') {
                let rest = split_timestamp(&text).map_or("", |s| s.1);
                assert!(!["ENCOUNTER_START", "ENCOUNTER_END", "\"ENCOUNTER_END\"", "WORLD_MARKER", "COMBAT_LOG_VERSION"].iter().any(|e| rest.starts_with(e)), "{line:?}");
            }
        }
        assert!(known > 10_000);
        assert_eq!(event_byte(b"12/28/2026 21:03:11.1234-3  ENCOUNTER_END,1\n"), Some(b'E'));
        assert_eq!(event_byte(b"9/28 21:03:11.123  WORLD_MARKER_REMOVED,1\r\n"), Some(b'W'));
    }

    /// Chega ao fim uma vez em `1`, no meio de uma linha; depois o log cresceu.
    struct Pauses(io::Cursor<Vec<u8>>, u64, bool);
    impl Read for Pauses {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if self.2 {
                return self.0.read(out);
            }
            let n = out.len().min((self.1 - self.0.position()) as usize);
            self.2 = n == 0;
            self.0.read(&mut out[..n])
        }
    }

    #[test]
    fn meia_linha_e_depois_o_resto() {
        let data = b"primeira\nsegunda\nterceira\n".to_vec();
        for at in 1..data.len() as u64 {
            for bytes in [1, 7, 300] {
                let pauses = || Pauses(io::Cursor::new(data.clone()), at, false);
                let (mut slow, mut fast) = (io::BufReader::new(pauses()), RawLines::new(pauses(), bytes));
                for _ in 0..7 {
                    let mut want = Vec::new();
                    slow.read_until(b'\n', &mut want).unwrap();
                    assert_eq!(fast.next().unwrap(), want, "{at} {bytes}");
                }
            }
        }
    }
}

#[cfg(test)]
mod one_file {
    use super::*;

    const LOG: &str = include_str!("../tests/fixtures/twin-fangs.txt");

    /// O log é trocado por outro (mesmos lugares, outros nomes) depois de aberto e antes de as threads lerem.
    #[test]
    fn log_trocado_depois_de_aberto() {
        let old = LOG.repeat(6);
        let new = old.replace("SPELL_DAMAGE", "SPELL_ENERGY").replace("Player-3209", "Player-4511");
        assert_eq!(old.len(), new.len());
        let (book, total) = (RuleBook::embedded(), old.len() as u64);
        let mut want = crate::analyze_reader(io::Cursor::new(&old), total, &book, 4, |_, _| {}).unwrap();
        want.parse_ms = 0;
        let want = serde_json::to_string(&want).unwrap();
        let name = |s: &str| std::env::temp_dir().join(format!("wipe-swap-{}-{s}.txt", std::process::id()));
        for round in 0..6 {
            std::fs::write(name("log"), &old).unwrap();
            std::fs::write(name("new"), &new).unwrap();
            let opened = File::open(name("log")).unwrap();
            std::fs::rename(name("new"), name("log")).unwrap();
            let file = opened;
            let mut got = analyze(file, total, &book, 4, 2, |_, _| {}).unwrap();
            got.parse_ms = 0;
            assert!(serde_json::to_string(&got).unwrap() == want, "rodada {round}: entrou o log novo");
        }
        std::fs::remove_file(name("log")).ok();
    }

    #[test]
    fn cada_leitor_tem_o_seu_lugar() {
        let path = std::env::temp_dir().join(format!("wipe-places-{}.txt", std::process::id()));
        std::fs::write(&path, b"0123456789").unwrap();
        let file = Arc::new(File::open(&path).unwrap());
        let (mut a, mut b) = (LogAt { file: file.clone(), at: 0 }, LogAt { file, at: 0 });
        let two = |r: &mut LogAt| {
            let mut out = [0; 2];
            r.read_exact(&mut out).unwrap();
            out
        };
        assert_eq!(b.seek(SeekFrom::Start(6)).unwrap(), 6);
        assert_eq!((two(&mut a), two(&mut b), two(&mut a)), (*b"01", *b"67", *b"23"));
        assert_eq!(a.seek(SeekFrom::Current(-3)).unwrap(), 1);
        assert_eq!(b.seek(SeekFrom::End(-1)).unwrap(), 9);
        assert_eq!((two(&mut a), b.read(&mut [0; 4]).unwrap(), b.read(&mut [0; 4]).unwrap()), (*b"12", 1, 0));
        assert!(a.seek(SeekFrom::Current(-9)).is_err());
        std::fs::remove_file(&path).ok();
    }
}

#[cfg(test)]
mod waiting_pulls {
    use super::*;

    fn job(id: usize, bytes: u64) -> Arc<Job> {
        Arc::new(Job { id, start: 7, body_end: 7 + bytes, end: 7 + bytes, closing: None, markers: Vec::new(), cuts: Vec::new(), read: AtomicU64::new(0), result: Mutex::new(None) })
    }

    fn all(sizes: &[u64]) -> Vec<usize> {
        let shared = Shared { pulls: usize::MAX, ..Default::default() };
        sizes.iter().enumerate().for_each(|(id, &n)| shared.push(job(id, n)));
        shared.close();
        (0..sizes.len()).map(|_| if let Task::Pull(j) = shared.next(None) { j.id } else { panic!("falta um pull") }).collect()
    }

    #[test]
    fn maior_primeiro_e_entre_iguais_o_primeiro() {
        let sizes: Vec<u64> = (0..500u64).map(|i| i * 7919 % 13).collect();
        let mut want: Vec<usize> = (0..sizes.len()).collect();
        want.sort_by_key(|&i| (Reverse(sizes[i]), i));
        assert_eq!(all(&sizes), want);
    }

    /// Pull vazio não custa mais porque há muitos à espera (a busca entre todos levava mais de 10 s aqui).
    #[test]
    fn muitos_pulls_vazios() {
        let started = Instant::now();
        assert_eq!(all(&vec![120; 100_000]).len(), 100_000);
        assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
    }
}

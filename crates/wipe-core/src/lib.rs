//! wipe-core: lê o `WoWCombatLog.txt` e gera um relatório por pull.

pub mod analysis;
pub mod assign;
mod bursts;
pub mod data;
pub mod fight;
pub mod gaze;
pub mod i18n;
pub mod local_pulls;
pub mod orbs;
pub mod pairing;
#[cfg(not(target_arch = "wasm32"))]
mod parallel;
pub mod replay;
pub mod markers;
pub mod peek;
pub mod positions;
pub mod probe;
pub mod report;
pub mod rotation;
pub mod rules;
pub mod setup;
pub mod summary;
pub mod timestamp;
pub mod tokenizer;
pub mod wcl;
pub mod wipecall;

use analysis::{feed_fields, finalize, PullBuilder};
use data::GameData;
use rules::RuleBook;
pub use report::*;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;
// no navegador (wasm) o std não tem relógio
#[cfg(not(target_arch = "wasm32"))]
use std::time::{Instant, SystemTime, UNIX_EPOCH};
#[cfg(target_arch = "wasm32")]
use web_time::{Instant, SystemTime, UNIX_EPOCH};
#[cfg(test)]
use timestamp::parse_timestamp;
use timestamp::{tz_offset_hours, Clock};
use tokenizer::{line_text, recycle, split_fields, split_timestamp};

/// Mapas por guid, consultados várias vezes por linha do log. A ordem deles não pode chegar ao
/// relatório (a do `HashMap` padrão também não podia: muda a cada execução).
pub(crate) type GuidMap<V> = rustc_hash::FxHashMap<String, V>;
/// O mesmo para os outros mapas da análise: as chaves vêm do log do próprio usuário, não precisam do hash
/// contra ataques do `HashMap` padrão.
pub(crate) use rustc_hash::{FxHashMap as HashMap, FxHashSet as HashSet};
pub(crate) type GuidSet = rustc_hash::FxHashSet<String>;

/// Opções da análise.
#[derive(Debug, Clone, Default)]
pub struct AnalyzeOptions {
    /// Pasta extra com regras de boss (*.yaml) que substituem as embutidas.
    pub rules_dir: Option<std::path::PathBuf>,
    /// ajustes do usuário por boss (`<encounter_id>.json`)
    pub tuning_dir: Option<std::path::PathBuf>,
    /// "Ignorar eventos após N mortes": depois da N-ésima morte de cada pull as estatísticas
    /// param de contar (0 = conta tudo). Pull que termina em kill não tem corte: a raid seguiu e
    /// matou o boss, então o resto da luta conta.
    pub death_cutoff: u32,
}

/// Analisa um arquivo de log. `progress(lidos, total)` é chamado ~200 vezes ao longo do arquivo.
pub fn analyze_file(path: &Path, opts: &AnalyzeOptions, progress: impl FnMut(u64, u64)) -> io::Result<LogReport> {
    let file = File::open(path)?;
    let total = file.metadata()?.len();
    let book = rule_book(opts);
    let mut report = analyze_open(file, total, &book, opts.death_cutoff, progress)?;
    report.file = path.display().to_string();
    for p in &mut report.pulls {
        p.log_file = Some(report.file.clone());
    }
    Ok(report)
}

#[cfg(not(target_arch = "wasm32"))]
fn analyze_open(file: File, total: u64, book: &RuleBook, death_cutoff: u32, progress: impl FnMut(u64, u64)) -> io::Result<LogReport> {
    match parallel::extra_threads(total) {
        0 => analyze_reader(BufReader::with_capacity(1 << 20, file), total, book, death_cutoff, progress),
        extra => parallel::analyze(file, total, book, death_cutoff, extra, progress),
    }
}

#[cfg(target_arch = "wasm32")]
fn analyze_open(file: File, total: u64, book: &RuleBook, death_cutoff: u32, progress: impl FnMut(u64, u64)) -> io::Result<LogReport> {
    analyze_reader(BufReader::with_capacity(1 << 20, file), total, book, death_cutoff, progress)
}

/// O que o leitor sabe do log fora dos pulls.
#[derive(Default)]
struct Header {
    lines: u64,
    log_version: Option<u32>,
    advanced_logging: bool,
}

fn log_report(header: Header, finished: Vec<analysis::FinishedPull>, started: Instant, book: &RuleBook, death_cutoff: u32) -> LogReport {
    let (pulls, ignored_short_pulls) = finalize(finished, GameData::shared());
    LogReport {
        file: String::new(),
        log_version: header.log_version,
        advanced_logging: header.advanced_logging,
        lines: header.lines,
        parse_ms: started.elapsed().as_millis() as u64,
        pulls,
        death_cutoff,
        ignored_short_pulls,
        rule_errors: book.errors.iter().chain(&crate::rotation::RotationBook::embedded().errors).cloned().collect(),
        local_logs: Vec::new(),
        wcl_pulls: 0,
        save_error: None,
    }
}

/// Um pull que chegou ao `ENCOUNTER_END`: onde começa, as marcas do começo e a posição dele no log.
struct Closing<'a> {
    offset: u64,
    markers: &'a [report::WorldMarker],
    id: usize,
}

/// Fecha o pull em `f` (`ENCOUNTER_END`). Kill que bateu o corte de mortes: relido sem o corte. Wipe com
/// call antes do corte (ou sem corte): relido parando nela. `again(fotos, corte)` relê o pull. Devolve se
/// releu (o leitor saiu do lugar).
fn close_pull(again: &mut dyn FnMut(Checkpoints, Option<i64>) -> io::Result<Option<PullBuilder>>, b: PullBuilder, mut saved: Checkpoints, f: &[&str], t: i64, at: &Closing, data: &GameData) -> io::Result<(analysis::FinishedPull, bool)> {
    let kill = f.get(5) == Some(&"1");
    let mut moved = false;
    let b = if kill && b.cut_by_deaths() {
        moved = true;
        again(std::mem::take(&mut saved), None)?.map(|b| b.with_markers(at.markers.to_vec())).unwrap_or(b)
    } else {
        b
    };
    let mut fp = b.finish(Some((f, t)), at.id, data);
    if let Some(call) = fp.pull.wipe_call.clone().filter(|c| !kill && crate::wipecall::applies(c, fp.pull.cutoff_t)) {
        moved = true;
        if let Some(b) = again(std::mem::take(&mut saved), Some(call.t))? {
            fp = b.with_markers(at.markers.to_vec()).finish(Some((f, t)), at.id, data);
            fp.pull.wipe_call = Some(crate::wipecall::reread(call, fp.pull.wipe_call.take()));
        }
    }
    fp.pull.log_offset = Some(at.offset);
    Ok((fp, moved))
}

fn rule_book(opts: &AnalyzeOptions) -> std::borrow::Cow<'static, RuleBook> {
    let mut book = RuleBook::embedded_shared();
    if let Some(dir) = &opts.rules_dir {
        book.to_mut().load_dir(dir);
    }
    if let Some(dir) = &opts.tuning_dir {
        book.to_mut().load_tuning_dir(dir);
    }
    book
}

/// Replay completo de um pull: relê só ele, a partir do `ENCOUNTER_START` em `offset`, guardando as
/// posições do pull inteiro, a vida, os debuffs e os eventos de cada player (`Pull.fight`). Sem o
/// corte de mortes: o replay mostra a luta toda.
pub fn analyze_pull_full(path: &Path, offset: u64, opts: &AnalyzeOptions) -> io::Result<Pull> {
    let reader = BufReader::with_capacity(1 << 20, File::open(path)?);
    let mut pull = analyze_pull_reader(reader, offset, &rule_book(opts))?;
    pull.log_file = Some(path.display().to_string());
    Ok(pull)
}

/// `analyze_pull_full` sobre qualquer leitor (no site, o arquivo escolhido no navegador).
pub fn analyze_pull_reader<R: BufRead + Seek>(mut reader: R, offset: u64, book: &RuleBook) -> io::Result<Pull> {
    let data = GameData::shared();
    let default_year = current_year();
    reader.seek(SeekFrom::Start(offset))?;
    let mut buf = Vec::with_capacity(4096);
    let mut clock = Clock::new(default_year);
    let mut spare: Vec<&str> = Vec::with_capacity(64);
    let mut current: Option<PullBuilder> = None;
    let mut end: Option<(Vec<String>, i64)> = None;
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf)? == 0 {
            break;
        }
        let line = line_text(&buf);
        let Some((ts, rest, t)) = clock.split(&line) else { continue };
        let mut f = recycle(std::mem::take(&mut spare));
        feed_fields(rest, &mut f);
        match (f[0], current.as_mut()) {
            ("ENCOUNTER_START", None) => current = Some(PullBuilder::start(&f, t, ts, tz_offset_hours(ts), book, 0).capture_fight(data)),
            ("ENCOUNTER_START", Some(_)) => break,
            ("ENCOUNTER_END", Some(_)) => {
                end = Some((f.iter().map(|s| s.to_string()).collect(), t));
                break;
            }
            (_, Some(b)) => b.feed(&f, t, data),
            _ => {}
        }
        spare = recycle(f);
    }
    let b = current.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing ENCOUNTER_START at offset"))?;
    let end_fields: Option<Vec<&str>> = end.as_ref().map(|(f, _)| f.iter().map(String::as_str).collect());
    let fp = b.finish(end_fields.as_deref().zip(end.as_ref().map(|e| e.1)), 0, data);
    let (mut pulls, _) = finalize(vec![fp], data);
    let mut pull = pulls.pop().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "pull too short"))?;
    pull.log_offset = Some(offset);
    Ok(pull)
}

/// Uma foto do pull a cada tanto tempo dele, e quantas ficam.
const CHECKPOINT_MS: i64 = 30_000;
/// Num pull longo, a distância é esta parte do pull até ali: copiar custa o tamanho dele.
const CHECKPOINT_PART: i64 = 10;
/// Depois disto não há foto nova: nenhuma luta dura tanto, é um pull que ficou sem `ENCOUNTER_END`.
const CHECKPOINT_UNTIL_MS: i64 = 20 * 60_000;
const CHECKPOINTS: usize = 2;

struct Checkpoint {
    /// maior instante (ms do pull) entre as linhas que o builder já recebeu
    seen: i64,
    /// byte da próxima linha
    offset: u64,
    builder: PullBuilder,
}

/// Fotos do pull em andamento, para a releitura não voltar ao começo dele.
#[derive(Default)]
struct Checkpoints {
    seen: i64,
    kept: Vec<Checkpoint>,
    /// a primeira linha não é `ENCOUNTER_START` exato: a releitura inteira não acharia o pull, a foto também não pode
    off: bool,
}

impl Checkpoints {
    fn for_start(event: &str) -> Self {
        Checkpoints { off: event != "ENCOUNTER_START", ..Default::default() }
    }

    /// Antes de `b` receber a linha de `offset`, no instante `t`.
    fn before_line(&mut self, b: &PullBuilder, t: i64, offset: u64) {
        if !self.off && self.seen < CHECKPOINT_UNTIL_MS && b.worth_saving() && self.kept.last().is_none_or(|c| self.seen - c.seen >= CHECKPOINT_MS.max(c.seen / CHECKPOINT_PART)) {
            if self.kept.len() == CHECKPOINTS {
                self.kept.remove(0);
            }
            self.kept.push(Checkpoint { seen: self.seen, offset, builder: b.clone() });
        }
        self.seen = self.seen.max(b.rel(t));
    }

    /// Uma linha do pull veio sem o fim dela (o log está crescendo): a releitura já a veria inteira, a foto não.
    fn half_line(&mut self) {
        self.off = true;
        self.kept.clear();
    }

    /// A foto mais nova que ainda vale: com `cut_at`, nenhuma linha dela pode ter chegado nesse instante.
    fn resume(self, cut_at: Option<i64>) -> Option<(u64, PullBuilder)> {
        let c = self.kept.into_iter().rev().find(|c| cut_at.is_none_or(|at| c.seen < at))?;
        Some((c.offset, c.builder.for_reread(cut_at)))
    }
}

/**
 * Relê um pull desde o `ENCOUNTER_START` em `offset` sem o corte de mortes, até o `ENCOUNTER_END`
 * (sem consumi-lo). `cut_at`: corta nesse instante (a call de wipe).
 */
fn reread_pull<R: BufRead + Seek>(reader: &mut R, offset: u64, saved: Checkpoints, default_year: i32, book: &RuleBook, data: &GameData, cut_at: Option<i64>) -> io::Result<Option<PullBuilder>> {
    let (offset, mut current) = match saved.resume(cut_at) {
        Some((at, b)) => (at, Some(b)),
        None => (offset, None),
    };
    reader.seek(SeekFrom::Start(offset))?;
    let mut buf = Vec::with_capacity(4096);
    let mut clock = Clock::new(default_year);
    let mut spare: Vec<&str> = Vec::with_capacity(64);
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf)? == 0 {
            return Ok(current);
        }
        let line = line_text(&buf);
        let Some((ts, rest, t)) = clock.split(&line) else { continue };
        let mut f = recycle(std::mem::take(&mut spare));
        feed_fields(rest, &mut f);
        match (f[0], current.as_mut()) {
            ("ENCOUNTER_START", None) => {
                let b = PullBuilder::start(&f, t, ts, tz_offset_hours(ts), book, 0);
                current = Some(match cut_at {
                    Some(at) => b.with_cut_at(at),
                    None => b,
                });
            }
            ("ENCOUNTER_END", _) => return Ok(current),
            (_, Some(b)) => b.feed(&f, t, data),
            _ => {}
        }
        spare = recycle(f);
    }
}

pub fn analyze_reader<R: BufRead + Seek>(
    mut reader: R,
    total: u64,
    book: &RuleBook,
    death_cutoff: u32,
    mut progress: impl FnMut(u64, u64),
) -> io::Result<LogReport> {
    let data = GameData::shared();
    let started = Instant::now();
    let default_year = current_year();

    let mut buf = Vec::with_capacity(4096);
    let mut bytes_read = 0u64;
    let mut last_progress = 0u64;
    let step = total / 200 + 1;
    let mut lines = 0u64;
    let mut log_version = None;
    let mut advanced_logging = false;
    let mut current: Option<PullBuilder> = None;
    let mut finished = Vec::new();
    // onde começou o pull atual: um kill que bateu o corte de mortes é relido daqui sem o corte
    let mut pull_offset = 0u64;
    let mut saved = Checkpoints::default();
    // marcas de chão: ficam de um pull para o outro
    let mut markers = markers::WorldMarkers::default();
    let mut pull_markers: Vec<report::WorldMarker> = Vec::new();
    let mut clock = Clock::new(default_year);
    let mut spare: Vec<&str> = Vec::with_capacity(64);

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        let half = buf.last() != Some(&b'\n');
        if half {
            saved.half_line();
        }
        let line_start = bytes_read;
        bytes_read += n as u64;
        lines += 1;
        if bytes_read - last_progress >= step {
            progress(bytes_read, total);
            last_progress = bytes_read;
        }

        let line = line_text(&buf);
        let Some((_, rest)) = split_timestamp(&line) else { continue };

        // Fora de encontro só interessam o cabeçalho e o início de encontros (pula trash rápido).
        let is_start = rest.starts_with("ENCOUNTER_START");
        if rest.starts_with("WORLD_MARKER") {
            let mut f = Vec::new();
            split_fields(rest, &mut f);
            markers.apply(&f);
        }
        if current.is_none() && !is_start {
            if rest.starts_with("COMBAT_LOG_VERSION") {
                let mut f = Vec::new();
                split_fields(rest, &mut f);
                log_version = f.get(1).and_then(|v| v.parse().ok());
                advanced_logging = f.iter().position(|v| *v == "ADVANCED_LOG_ENABLED").and_then(|i| f.get(i + 1)) == Some(&"1");
            }
            continue;
        }

        let Some((ts, _, t)) = clock.split(&line) else { continue };
        let mut f = recycle(std::mem::take(&mut spare));
        feed_fields(rest, &mut f);

        if is_start {
            if let Some(prev) = current.take() {
                let mut fp = prev.finish(None, finished.len(), data);
                fp.pull.log_offset = Some(pull_offset);
                finished.push(fp);
            }
            // ENCOUNTER_START,id,nome,dificuldade,tamanho,instância
            pull_markers = markers.snapshot(f.get(5).and_then(|v| v.parse().ok()).unwrap_or(0));
            current = Some(PullBuilder::start(&f, t, ts, tz_offset_hours(ts), book, death_cutoff).with_markers(pull_markers.clone()));
            pull_offset = line_start;
            saved = Checkpoints::for_start(f[0]);
            if half {
                saved.half_line();
            }
        } else if f[0] == "ENCOUNTER_END" {
            if let Some(b) = current.take() {
                let at = Closing { offset: pull_offset, markers: &pull_markers, id: finished.len() };
                let mut again = |saved: Checkpoints, cut_at: Option<i64>| reread_pull(&mut reader, pull_offset, saved, default_year, book, data, cut_at);
                let (fp, moved) = close_pull(&mut again, b, std::mem::take(&mut saved), &f, t, &at, data)?;
                if moved {
                    reader.seek(SeekFrom::Start(bytes_read))?;
                }
                finished.push(fp);
            }
        } else if let Some(b) = current.as_mut() {
            saved.before_line(b, t, line_start);
            b.feed(&f, t, data);
        }
        spare = recycle(f);
    }
    if let Some(b) = current.take() {
        let mut fp = b.finish(None, finished.len(), data);
        fp.pull.log_offset = Some(pull_offset);
        finished.push(fp);
    }
    progress(total, total);

    Ok(log_report(Header { lines, log_version, advanced_logging }, finished, started, book, death_cutoff))
}

/// Junta pulls de fontes diferentes da mesma noite (log do PC + Warcraft Logs): ordena pelo
/// horário e refaz a numeração (id e "pull N" de cada boss e dificuldade).
pub fn merge_pulls(mut pulls: Vec<Pull>) -> Vec<Pull> {
    pulls.sort_by_key(|p| p.start_ms);
    let mut counters: std::collections::HashMap<(u32, u32), u32> = std::collections::HashMap::new();
    for (i, p) in pulls.iter_mut().enumerate() {
        p.id = i;
        let c = counters.entry((p.encounter_id, p.difficulty_id)).or_insert(0);
        *c += 1;
        p.pull_number = *c;
        p.pull_number_all = *c;
    }
    pulls
}

pub(crate) fn current_year() -> i32 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    1970 + (secs as f64 / 86_400.0 / 365.2425) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    const LOG: &str = include_str!("../tests/fixtures/twin-fangs.txt");

    fn line_start(log: &str, i: usize) -> usize {
        log[..i].rfind('\n').map_or(0, |n| n + 1)
    }

    /// Começo de cada `ENCOUNTER_START`.
    fn pulls(log: &str) -> Vec<usize> {
        log.match_indices("ENCOUNTER_START").map(|(i, _)| line_start(log, i)).collect()
    }

    /// Tudo o que o `finish` do builder relido produz.
    fn finished(log: &str, offset: usize, saved: Checkpoints, cut_at: Option<i64>) -> serde_json::Value {
        let (book, data) = (RuleBook::embedded_shared(), GameData::shared());
        let mut reader = Cursor::new(log.as_bytes());
        let b = reread_pull(&mut reader, offset as u64, saved, 2026, &book, data, cut_at).unwrap().expect("pull");
        let end = log[offset..].lines().find(|l| l.contains("ENCOUNTER_END")).expect("END");
        let (ts, rest) = split_timestamp(end).unwrap();
        let mut f = Vec::new();
        split_fields(rest, &mut f);
        let fp = b.finish(Some((f.as_slice(), parse_timestamp(ts, 2026).unwrap())), 0, data);
        let deaths: Vec<_> = fp.pending_deaths.iter().map(|d| (&d.death, &d.casts_before)).collect();
        serde_json::to_value((&fp.pull, deaths)).unwrap()
    }

    /// Primeira leitura do pull em `offset`, chamando `each(builder, maior instante visto, byte da próxima linha)`.
    fn first_read(log: &str, offset: usize, death_cutoff: u32, mut each: impl FnMut(&PullBuilder, i64, usize)) {
        let (book, data) = (RuleBook::embedded_shared(), GameData::shared());
        let (mut at, mut seen) = (offset, 0i64);
        let mut current: Option<PullBuilder> = None;
        for raw in log[offset..].split_inclusive('\n') {
            let line = at;
            at += raw.len();
            let Some((ts, rest)) = split_timestamp(raw) else { continue };
            let Some(t) = parse_timestamp(ts, 2026) else { continue };
            let mut f = Vec::new();
            split_fields(rest, &mut f);
            if f[0] == "ENCOUNTER_END" {
                break;
            }
            match current.as_mut() {
                None => current = Some(PullBuilder::start(&f, t, ts, tz_offset_hours(ts), &book, death_cutoff)),
                Some(b) => {
                    each(b, seen, line);
                    seen = seen.max(b.rel(t));
                    b.feed(&f, t, data);
                }
            }
        }
    }

    /// Uma foto em qualquer ponto dá o mesmo resultado que reler o pull inteiro.
    fn oracle(log: &str) -> usize {
        let mut tried = 0;
        for &offset in &pulls(log) {
            if !log[offset..].contains("ENCOUNTER_END") {
                continue;
            }
            for cutoff in [0, 4] {
                let mut n = 0usize;
                first_read(log, offset, cutoff, |b, seen, next| {
                    if !b.worth_saving() {
                        return;
                    }
                    n += 1;
                    if n % 7 != 1 {
                        return;
                    }
                    let one = || Checkpoints { seen, off: false, kept: vec![Checkpoint { seen, offset: next as u64, builder: b.clone() }] };
                    assert!(one().resume(Some(seen)).is_none(), "uma linha da foto já chegou no corte");
                    assert!(one().resume(Some(seen + 1)).is_some());
                    for cut_at in [None, Some(seen), Some(seen + 1), Some(1), Some(i64::MAX)] {
                        assert_eq!(finished(log, offset, one(), cut_at), finished(log, offset, Checkpoints::default(), cut_at), "byte {next}, corte {cut_at:?}");
                    }
                    tried += 1;
                });
            }
        }
        tried
    }

    #[test]
    fn foto_igual_a_releitura_inteira() {
        assert!(oracle(LOG) > 0);
    }

    #[test]
    fn foto_com_linha_que_volta_no_tempo() {
        // uma linha depois da primeira morte ganha o horário de umas 200 linhas antes
        let died = line_start(LOG, LOG.find("UNIT_DIED").unwrap());
        let lines: Vec<&str> = LOG.split_inclusive('\n').collect();
        let i = LOG[..died].matches('\n').count();
        let ts = |l: &str| l.split("  ").next().unwrap().to_string();
        let back = lines[i + 10].replacen(&ts(lines[i + 10]), &ts(lines[i - 200]), 1);
        let log: String = lines.iter().enumerate().map(|(k, l)| if k == i + 10 { back.as_str() } else { *l }).collect();
        assert!(oracle(&log) > 0);
    }

    #[test]
    fn kill_com_cinco_mortes_relido_de_uma_foto() {
        // pull 3 (kill, 3 min) com mortes a 0:30, 0:31, 0:32, 2:00 e 2:01
        let mut log = LOG.to_string();
        for (time, guid) in [("21:15:30", "3D"), ("21:15:31", "3E"), ("21:15:32", "3F"), ("21:17:00", "3D"), ("21:17:01", "3E")] {
            let from = pulls(&log)[2];
            let stamp = format!("9/28/2026 {time}.0000-3");
            let at = from + log[from..].split_inclusive('\n').scan(0usize, |n, l| { let at = *n; *n += l.len(); Some((at, l)) }).find(|(_, l)| l.split("  ").next().unwrap() >= stamp.as_str()).unwrap().0;
            log.insert_str(at, &format!("{stamp}  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-3209-0A1B2C{guid},\"X\",0x511,0x0,0\n"));
        }
        let report = |cutoff| analyze_reader(Cursor::new(log.as_bytes()), 0, &RuleBook::embedded(), cutoff, |_, _| {}).unwrap();
        let (cut, full) = (report(4), report(0));
        assert!(cut.pulls[2].success);
        assert_eq!(cut.pulls[2].deaths.len(), 5);
        assert_eq!(serde_json::to_value(&cut.pulls[2]).unwrap(), serde_json::to_value(&full.pulls[2]).unwrap());
    }
}

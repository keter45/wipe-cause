//! Análise a partir do Warcraft Logs, sem o log no PC: baixa os eventos de cada fight de boss
//! pela API e passa para o `WclAnalyzer` do núcleo, um fight por vez (a noite inteira tem ~3
//! milhões de eventos; nada disso fica inteiro na memória). Cada fight vem em fatias de tempo, e o
//! servidor já tira os tipos de evento que o motor não usa. Os próximos fights descem enquanto o
//! atual é analisado (`wcl_pool`) e enquanto os logs do PC são lidos.
//!
//! Os eventos de fights já terminados não mudam: ficam no disco (gzip, só os campos que o
//! motor usa) para que reanalisar — regra ajustada, corte de mortes — não gaste os pontos da
//! API de novo. Guardamos os últimos reports abertos.

use crate::wcl::api_query;
use crate::wcl_pool::{self, Step};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use wipe_core::rules::RuleBook;
use wipe_core::local_pulls::{local_pulls, LocalPull};
use wipe_core::wcl::{covered_by, event_slices, events_filter, missing_before_analysis, missing_fights, raid_fights, reference_filter, slim_slice_page, WclAnalyzer, WclFight};
use wipe_core::{merge_pulls, AnalyzeOptions, LogReport, Pull};
use wipe_core::i18n::pick;

/// "Caminho" de uma análise do Warcraft Logs (no lugar do arquivo de log).
pub const PREFIX: &str = "wcl:";
/// Reports com eventos guardados no disco.
const KEEP_REPORTS: usize = 6;
/// Fight com eventos do report depois dele (ou report parado há um tempo) não muda mais;
/// antes disso, num log ao vivo, ainda pode estar chegando: não vai para o disco.
const SETTLED_AFTER_MS: i64 = 30_000;
const REPORT_IDLE_MS: i64 = 10 * 60_000;

/// Códigos dos reports de uma análise do Warcraft Logs (`wcl:A` ou, noite com vários
/// reports, `wcl:A,B`). Vazio se o caminho é de um log local.
pub fn codes_of(path: &str) -> Vec<&str> {
    path.strip_prefix(PREFIX).map(|c| c.split(',').filter(|c| !c.is_empty()).collect()).unwrap_or_default()
}

const REPORT_QUERY: &str = "query R($code: String!) {
  reportData { report(code: $code) {
    code title startTime endTime
    guild { name server { slug region { slug } } }
    fights { id encounterID name difficulty kill startTime endTime size }
    masterData(translate: false) {
      actors { id gameID name server type subType petOwner }
      abilities { gameID name type }
    }
  } }
}";

const EVENTS_QUERY: &str = "query E($code: String!, $fight: Int!, $start: Float!, $end: Float!, $filter: String) {
  reportData { report(code: $code) {
    events(fightIDs: [$fight], startTime: $start, endTime: $end, includeResources: true, limit: 10000, filterExpression: $filter) { data nextPageTimestamp }
  } }
}";

/// Pasta dos eventos baixados; muda de versão quando o cache antigo não serve mais.
const CACHE_DIR: &str = "wcl-events-v5";

fn cache_dir(app: &AppHandle, code: &str) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(CACHE_DIR).join(code))
}

/// O fim do fight entra no nome: um fight guardado pela metade, se crescer no report, é baixado de novo.
fn fight_file(dir: &Path, fight_id: i64, end_time: i64) -> PathBuf {
    dir.join(format!("fight-{fight_id}-{end_time}.json.gz"))
}

fn read_cached(file: &Path) -> Option<Vec<Value>> {
    let mut text = String::new();
    GzDecoder::new(std::fs::File::open(file).ok()?).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_cached(file: &Path, events: &[Value]) {
    let Some(dir) = file.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let tmp = file.with_extension("tmp");
    // Com buffer: sem ele, o JSON chega ao gzip em milhões de pedaços minúsculos, e guardar um
    // fight longo (~330 mil eventos) levava tanto quanto baixá-lo.
    let ok = std::fs::File::create(&tmp).ok().and_then(|f| {
        let mut out = std::io::BufWriter::with_capacity(1 << 20, GzEncoder::new(f, Compression::fast()));
        serde_json::to_writer(&mut out, events).ok()?;
        out.into_inner().ok()?.finish().ok()?.flush().ok()
    });
    if ok.is_some() {
        let _ = std::fs::rename(&tmp, file);
    } else {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// Mantém só os reports usados mais recentemente (e apaga as pastas de versões antigas do cache).
fn prune(root: &Path) {
    if let Some(parent) = root.parent() {
        for e in std::fs::read_dir(parent).into_iter().flatten().flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("wcl-events-v") && name != CACHE_DIR {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let Ok(rd) = std::fs::read_dir(root) else { return };
    let mut dirs: Vec<(SystemTime, PathBuf)> =
        rd.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).filter(|(_, p)| p.is_dir()).collect();
    dirs.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, p) in dirs.into_iter().skip(KEEP_REPORTS) {
        let _ = std::fs::remove_dir_all(p);
    }
}

/// Os eventos de uma resposta. Sem a lista (report nulo, sem `errors`) é erro: tratada como página
/// vazia, o fight iria para o disco como completo.
fn page_events(page: &mut Value) -> Result<&mut Value, String> {
    let events = &mut page["reportData"]["report"]["events"];
    if events["data"].is_array() {
        return Ok(events);
    }
    Err(pick("O Warcraft Logs respondeu sem os eventos do fight; tente de novo.", "Warcraft Logs answered without the events of the fight; try again."))
}

/// O fight já pode ir para o disco? `span` = início e fim do report (epoch ms); `fight_end` é
/// relativo ao início do report, como todo tempo de fight no WCL. Assentou se o report tem eventos
/// depois dele, ou se o report não recebe nada há REPORT_IDLE_MS (log ao vivo parado).
/// O mesmo que `fightSettled` em src/web/wcl.ts.
fn fight_settled((start, end): (i64, i64), fight_end: i64, now: i64) -> bool {
    end - start - fight_end > SETTLED_AFTER_MS || now - end > REPORT_IDLE_MS
}

/// A próxima página de uma resposta. O instante tem de avançar: parado, a mesma página seria pedida para sempre.
fn next_page(events: &Value, from: f64) -> Result<Option<f64>, String> {
    match events["nextPageTimestamp"].as_f64() {
        Some(next) if next <= from => Err(pick("O Warcraft Logs mandou a mesma página de eventos outra vez; a importação parou.", "Warcraft Logs sent the same page of events again; the import was stopped.")),
        next => Ok(next),
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Folga ao procurar a noite nos logs do PC.
const NIGHT_MARGIN_MS: i64 = 10 * 60_000;

/// O que os logs do PC têm da noite.
#[derive(Default)]
struct LocalNight {
    pulls: Vec<Pull>,
    logs: Vec<String>,
    errors: Vec<String>,
}

/// Análise dos logs do PC em outra thread, um depois do outro.
struct LocalLogs {
    /// parte lida, de 0 a 1
    read: mpsc::Receiver<f64>,
    thread: Option<JoinHandle<LocalNight>>,
    night: LocalNight,
    stop: Arc<AtomicBool>,
}

impl LocalLogs {
    fn start(paths: Vec<PathBuf>, opts: AnalyzeOptions, (from, to): (i64, i64)) -> Self {
        let (tx, read) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::spawn(move || {
            let mut night = LocalNight::default();
            let sizes: Vec<u64> = paths.iter().map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)).collect();
            let total = sizes.iter().sum::<u64>().max(1) as f64;
            let mut before = 0;
            for (path, size) in paths.iter().zip(sizes) {
                if stopped.load(Ordering::Relaxed) {
                    break;
                }
                let report = wipe_core::analyze_file(path, &opts, |read, _| {
                    let _ = tx.send(((before + read.min(size)) as f64 / total).min(1.0));
                });
                before += size;
                let Ok(r) = report else { continue };
                let fresh: Vec<Pull> = r
                    .pulls
                    .into_iter()
                    .filter(|p| p.start_ms >= from && p.start_ms <= to && !covered_by(&night.pulls, p.encounter_id, p.start_ms))
                    .collect();
                if !fresh.is_empty() {
                    night.logs.push(path.display().to_string());
                    night.pulls.extend(fresh);
                    night.errors = r.rule_errors;
                }
            }
            night
        });
        LocalLogs { read, thread: Some(thread), night: LocalNight::default(), stop }
    }

    /// Espera o fim, com o andamento em `on_read`.
    fn wait(&mut self, mut on_read: impl FnMut(f64)) -> &LocalNight {
        if let Some(thread) = self.thread.take() {
            self.read.iter().for_each(&mut on_read);
            self.night = thread.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic));
        }
        &self.night
    }
}

impl Drop for LocalLogs {
    /// Erro no download: ninguém espera; a thread termina no log em que está.
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Andamento da importação numa barra só, que nunca volta.
struct Bar<F: FnMut(u64, u64)> {
    out: F,
    /// parte da barra que é dos logs do PC
    share: f64,
    read: f64,
    /// 0 a 100 por fight
    fights: Vec<u64>,
    last: Option<u64>,
}

const BAR: u64 = 10_000;

impl<F: FnMut(u64, u64)> Bar<F> {
    fn new(out: F) -> Self {
        Bar { out, share: 0.0, read: 0.0, fights: Vec::new(), last: None }
    }
    fn show(&mut self) {
        let net = self.fights.iter().sum::<u64>() as f64 / (self.fights.len() as f64 * 100.0).max(1.0);
        let at = ((self.share * self.read + (1.0 - self.share) * net) * BAR as f64) as u64;
        if self.last.is_none_or(|last| at > last) {
            self.last = Some(at);
            (self.out)(at, BAR);
        }
    }
    fn read(&mut self, part: f64) {
        self.read = part;
        self.show();
    }
    fn page(&mut self, fight: usize) {
        self.fights[fight] = (self.fights[fight] + 8).min(95);
        self.show();
    }
    fn done(&mut self, fight: usize) {
        self.fights[fight] = 100;
        self.show();
    }
}

/// Analisa a noite dos reports (um ou mais, da mesma raid), sempre pelo mais barato: o que
/// estiver num log deste PC sai do log; do Warcraft Logs só se baixa o que falta. Entre
/// reports, cada pull vem de uma fonte só (`dedupe`). `progress(feitos, total)` por página e log.
pub fn analyze(
    app: &AppHandle,
    codes: &[&str],
    book: RuleBook,
    local_opts: &AnalyzeOptions,
    tz_hours: f64,
    progress: impl FnMut(u64, u64),
) -> Result<LogReport, String> {
    let mut timing = Timing::new(app);
    let death_cutoff = local_opts.death_cutoff;
    let mut analyzer = WclAnalyzer::new(book.clone(), death_cutoff, tz_hours);
    let mut reports = Vec::new();
    // (início, fim) de cada report, para saber se um fight já não muda
    let mut spans = Vec::new();
    for code in codes {
        let mut data = api_query(REPORT_QUERY, &serde_json::json!({ "code": code }))?;
        let report = data["reportData"]["report"].take();
        if report.is_null() {
            return Err(pick(format!("Report {code} não encontrado no Warcraft Logs (ele é privado ou o código está errado)."), format!("Report {code} not found on Warcraft Logs (it's private or the code is wrong).")));
        }
        analyzer.add_report(&report, None)?;
        spans.push((report["startTime"].as_i64().unwrap_or(0), report["endTime"].as_i64().unwrap_or(0)));
        reports.push(report);
    }
    // o app é para raid: fights de masmorra (M+) nem entram
    let all = raid_fights(analyzer.fights());
    if all.is_empty() {
        return Err(pick("Nenhum boss nos reports.", "No bosses in the reports."));
    }
    timing.mark("reports");

    // 1) o que já está num log do PC, analisado enquanto o resto desce
    let from = all.iter().map(|f| f.abs_start).min().unwrap_or(0) - NIGHT_MARGIN_MS;
    let to = all.iter().map(|f| spans[f.report].0 + f.end_time).max().unwrap_or(0) + NIGHT_MARGIN_MS;
    let paths = crate::logs::local_logs_between(app, from, to);
    let mut bar = Bar::new(progress);
    bar.share = if paths.is_empty() { 0.0 } else { 1.0 / 3.0 };
    let mut local = LocalLogs::start(paths.clone(), local_opts.clone(), (from, to));
    let expected: Option<Vec<Vec<LocalPull>>> = paths.iter().map(|p| std::fs::File::open(p).and_then(|f| local_pulls(BufReader::with_capacity(1 << 20, f))).ok()).collect();
    let expected = expected.and_then(|logs| missing_before_analysis(&all, &logs, (from, to)));
    timing.mark(if expected.is_some() { "local-scan" } else { "local-scan-unsure" });

    // 2) do Warcraft Logs, só os pulls que faltam. Sem certeza de quais são, espera os logs do PC
    let truth = |night: &LocalNight| missing_fights(&all, |encounter_id, at| covered_by(&night.pulls, encounter_id, at));
    let fights = match expected {
        Some(fights) => fights,
        None => truth(local.wait(|part| bar.read(part))),
    };
    if fights.is_empty() && !paths.is_empty() {
        bar.share = 1.0;
    }
    let source = Source { app, codes, spans: &spans, kept: Mutex::default() };
    download(&source, &mut analyzer, &fights, &mut bar, &local.read, &mut timing)?;
    timing.mark("download");
    let missing = truth(local.wait(|part| bar.read(part)));
    timing.mark("local-wait");
    if !missing.iter().map(|f| (f.report, f.id)).eq(fights.iter().map(|f| (f.report, f.id))) {
        // o log do PC mudou entre a leitura rápida e a análise: refaz com os fights certos (os que
        // já desceram estão no disco, ou em `kept`)
        analyzer = WclAnalyzer::new(book, death_cutoff, tz_hours);
        for report in &reports {
            analyzer.add_report(report, None)?;
        }
        download(&source, &mut analyzer, &missing, &mut bar, &local.read, &mut timing)?;
        timing.mark("download-again");
    }
    let LocalNight { pulls: local_pulls, logs: local_logs, errors: local_errors } = std::mem::take(&mut local.night);

    mark_used(app, codes);
    (bar.out)(BAR, BAR);
    let mut r = analyzer.finish();
    r.file = format!("{PREFIX}{}", codes.join(","));
    r.wcl_pulls = r.pulls.len() as u32;
    if !local_pulls.is_empty() {
        let mut pulls = r.pulls;
        pulls.extend(local_pulls);
        r.pulls = merge_pulls(pulls);
        r.local_logs = local_logs;
        if r.rule_errors.is_empty() {
            r.rule_errors = local_errors;
        }
    }
    timing.mark("finish");
    Ok(r)
}

/// De onde vêm os fights de uma noite.
struct Source<'a> {
    app: &'a AppHandle,
    codes: &'a [&'a str],
    spans: &'a [(i64, i64)],
    /// (report, fight) que desceu e ainda pode mudar, então não vai para o disco: se for preciso refazer
    /// a análise, ele não é consultado outra vez. Num report ao vivo é só o fim da noite.
    kept: Mutex<HashMap<(usize, i64), Vec<Value>>>,
}

/// Os fights, na ordem, para o analisador.
fn download<F: FnMut(u64, u64)>(source: &Source, analyzer: &mut WclAnalyzer, fights: &[WclFight], bar: &mut Bar<F>, read: &mpsc::Receiver<f64>, timing: &mut Timing) -> Result<(), String> {
    let kept = || source.kept.lock().unwrap_or_else(|e| e.into_inner());
    let wanted: Vec<Wanted> = fights
        .iter()
        .map(|f| Wanted { kept: Mutex::new(kept().remove(&(f.report, f.id))), ..Wanted::new(source.app, source.codes[f.report], f.id, (f.start_time, f.end_time), source.spans[f.report]) })
        .collect();
    bar.fights = vec![0; fights.len()];
    bar.show();
    feed(&wanted, |vars| api_query(EVENTS_QUERY, vars), |step| {
        if let Some(part) = read.try_iter().last() {
            bar.read(part);
        }
        match step {
            Fed::Page(i) => {
                timing.pages += 1;
                bar.page(i);
            }
            Fed::Fight(i, events) => {
                timing.fights += 1;
                analyzer.begin_fight(fights[i].report, fights[i].id)?;
                analyzer.push_events(events);
                bar.done(i);
            }
        }
        Ok(())
    })?;
    kept().extend(fights.iter().zip(wanted).filter_map(|(f, w)| Some(((f.report, f.id), w.kept.into_inner().ok()??))));
    Ok(())
}

/// Um fight a trazer do disco ou da API.
struct Wanted {
    code: String,
    fight_id: i64,
    slices: Vec<(i64, i64)>,
    end_time: i64,
    span: (i64, i64),
    file: Option<PathBuf>,
    filter: String,
    /// os eventos, se o fight ainda pode mudar: antes de `feed`, de uma vez anterior; depois, para a próxima
    kept: Mutex<Option<Vec<Value>>>,
}

impl Wanted {
    fn new(app: &AppHandle, code: &str, fight_id: i64, (start_time, end_time): (i64, i64), span: (i64, i64)) -> Self {
        let file = cache_dir(app, code).map(|d| fight_file(&d, fight_id, end_time));
        Wanted { code: code.to_string(), fight_id, slices: event_slices(start_time, end_time), end_time, span, file, filter: events_filter(), kept: Mutex::default() }
    }
    fn kept(&self) -> std::sync::MutexGuard<'_, Option<Vec<Value>>> {
        self.kept.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Páginas que o fight deve ocupar, se já foi baixado (~10 mil eventos a cada 18 s de raid).
    fn stored(&self) -> usize {
        let there = self.kept().is_some() || self.file.as_deref().is_some_and(Path::exists);
        if there { 1 + ((self.end_time - self.slices[0].0) / 18_000).max(0) as usize } else { 0 }
    }
    fn load(&self) -> Option<Vec<Value>> {
        let kept = self.kept().take();
        kept.or_else(|| self.file.as_deref().and_then(read_cached))
    }
    fn save(&self, events: Vec<Value>) {
        if !fight_settled(self.span, self.end_time, now_ms()) {
            *self.kept() = Some(events);
        } else if let Some(file) = &self.file {
            write_cached(file, &events);
        }
    }
}

enum Fed<'a> {
    Page(usize),
    Fight(usize, &'a [Value]),
}

/// Os eventos enxutos de cada fight, na ordem: do disco, se já foram baixados; senão da API
/// (`query(variáveis)` = resposta da `EVENTS_QUERY`), guardando os que não mudam mais.
fn feed(wanted: &[Wanted], query: impl Fn(&Value) -> Result<Value, String> + Sync, mut on: impl FnMut(Fed) -> Result<(), String>) -> Result<(), String> {
    let fights: Vec<wcl_pool::Fight> =
        wanted.iter().map(|w| wcl_pool::Fight { starts: w.slices.iter().map(|s| s.0 as f64).collect(), stored: w.stored() }).collect();
    let load = |fight: usize| wanted[fight].load();
    let fetch = |fight: usize, slice: usize, from: f64| -> Result<(Vec<Value>, Option<f64>), String> {
        let w = &wanted[fight];
        let end = w.slices[slice].1;
        let mut page = query(&serde_json::json!({ "code": w.code, "fight": w.fight_id, "start": from, "end": end, "filter": w.filter }))?;
        let events = page_events(&mut page)?;
        let next = next_page(events, from)?;
        let data = match events["data"].take() {
            Value::Array(v) => v,
            _ => Vec::new(),
        };
        Ok((slim_slice_page(data, (slice + 1 < w.slices.len()).then_some(end)), next))
    };
    wcl_pool::run(&fights, load, fetch, |step| match step {
        Step::Page(fight) => on(Fed::Page(fight)),
        Step::Ready { fight, events, stored } => {
            on(Fed::Fight(fight, &events))?;
            if !stored {
                wanted[fight].save(events);
            }
            Ok(())
        }
        Step::Unused { fight, events } => {
            wanted[fight].save(events);
            Ok(())
        }
    })
}

/// Com a variável de ambiente `WIPE_WCL_TIMING`, cada importação acrescenta uma linha em
/// `wcl-timing.log`, na pasta de dados do app: os segundos de cada etapa e quantos fights e páginas
/// (nada do report nem do login). Desligado por padrão.
struct Timing {
    file: Option<PathBuf>,
    since: Instant,
    line: String,
    fights: u32,
    pages: u32,
}

impl Timing {
    fn new(app: &AppHandle) -> Self {
        let file = std::env::var_os("WIPE_WCL_TIMING").and_then(|_| Some(app.path().app_data_dir().ok()?.join("wcl-timing.log")));
        Timing { file, since: Instant::now(), line: String::new(), fights: 0, pages: 0 }
    }
    fn mark(&mut self, step: &str) {
        self.line += &format!("{step}={:.2}s ", self.since.elapsed().as_secs_f64());
        self.since = Instant::now();
    }
}

impl Drop for Timing {
    fn drop(&mut self) {
        let Some(file) = &self.file else { return };
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
            let _ = writeln!(f, "{}fights={} pages={}", self.line, self.fights, self.pages);
        }
    }
}

/// Marca os reports como usados agora e apaga os eventos dos mais antigos.
fn mark_used(app: &AppHandle, codes: &[&str]) {
    for code in codes {
        if let Some(d) = cache_dir(app, code) {
            // marca o report como usado agora (a limpeza mantém os mais recentes)
            let _ = std::fs::create_dir_all(&d);
            let _ = std::fs::remove_file(d.join(".used"));
            let _ = std::fs::File::create(d.join(".used"));
        }
    }
    if let Some(root) = cache_dir(app, "x").and_then(|d| d.parent().map(Path::to_path_buf)) {
        prune(&root);
    }
}

/// Replay completo de um pull analisado pelo Warcraft Logs (`log_file` = `wcl:<código>`,
/// `log_offset` = id do fight): só os eventos desse fight, do disco ou baixados.
pub fn replay(app: &AppHandle, code: &str, fight_id: i64, book: RuleBook, tz_hours: f64) -> Result<Pull, String> {
    let data = api_query(REPORT_QUERY, &serde_json::json!({ "code": code }))?;
    let report = &data["reportData"]["report"];
    if report.is_null() {
        return Err(pick(format!("Report {code} não encontrado no Warcraft Logs (ele é privado ou o código está errado)."), format!("Report {code} not found on Warcraft Logs (it's private or the code is wrong).")));
    }
    let mut analyzer = WclAnalyzer::new(book, 0, tz_hours);
    analyzer.add_report(report, None)?;
    let fight = analyzer
        .fights()
        .iter()
        .find(|f| f.id == fight_id)
        .map(|f| (f.start_time, f.end_time))
        .ok_or_else(|| pick(format!("O fight {fight_id} não está mais no report {code} do Warcraft Logs."), format!("Fight {fight_id} is no longer in the Warcraft Logs report {code}.")))?;
    analyzer.begin_replay(0, fight_id)?;
    let span = (report["startTime"].as_i64().unwrap_or(0), report["endTime"].as_i64().unwrap_or(0));
    feed(&[Wanted::new(app, code, fight_id, fight, span)], |vars| api_query(EVENTS_QUERY, vars), |step| {
        if let Fed::Fight(_, events) = step {
            analyzer.push_events(events);
        }
        Ok(())
    })?;
    mark_used(app, &[code]);
    analyzer.replay().ok_or_else(|| pick("pull curto demais para o replay", "pull too short for the replay"))
}

/// Pasta dos eventos de jogadores de referência (um arquivo por jogador e fight) e quantos ficam.
const REFS_DIR: &str = "wcl-refs-v1";
const KEEP_REFS: usize = 30;

/// O fight de um jogador de referência, só até `cut_ms`. `report` é a resposta da consulta do fight, que a
/// tela já tem; os eventos são só os dele (`reference_filter`), baixados uma vez e guardados no disco.
#[allow(clippy::too_many_arguments)]
pub fn reference(app: &AppHandle, report: &Value, fight_id: i64, name: &str, mate: &str, cut_ms: i64, book: RuleBook, tz_hours: f64) -> Result<Pull, String> {
    let mut analyzer = WclAnalyzer::new(book, 0, tz_hours);
    analyzer.add_report(report, None)?;
    let missing = || pick("O Warcraft Logs não devolveu esse fight.", "Warcraft Logs didn't return that fight.");
    let fight = analyzer.fights().iter().find(|f| f.id == fight_id).map(|f| (f.start_time, f.end_time)).ok_or_else(missing)?;
    analyzer.begin_reference(0, fight_id, cut_ms)?;
    let code: String = report["code"].as_str().unwrap_or("").chars().filter(char::is_ascii_alphanumeric).collect();
    let who = name.bytes().map(|b| format!("{b:02x}")).collect::<String>();
    let dir = app.path().app_data_dir().ok().map(|d| d.join(REFS_DIR));
    let span = (report["startTime"].as_i64().unwrap_or(0), report["endTime"].as_i64().unwrap_or(0));
    let wanted = Wanted {
        file: dir.as_ref().map(|d| d.join(format!("{code}-{fight_id}-{who}-{}.json.gz", fight.1))),
        filter: reference_filter(name, mate),
        ..Wanted::new(app, &code, fight_id, fight, span)
    };
    feed(std::slice::from_ref(&wanted), |vars| api_query(EVENTS_QUERY, vars), |step| {
        if let Fed::Fight(_, events) = step {
            analyzer.push_events(events);
        }
        Ok(())
    })?;
    if let Some(file) = &wanted.file {
        // usado agora: a limpeza mantém os mais recentes
        let _ = std::fs::File::options().append(true).open(file).and_then(|f| f.set_modified(SystemTime::now()));
    }
    if let Some(dir) = dir {
        keep_newest(&dir, KEEP_REFS);
    }
    analyzer.finish().pulls.pop().ok_or_else(missing)
}

fn keep_newest(dir: &Path, keep: usize) {
    let mut files: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_page_that_does_not_move_on_is_an_error() {
        let next = |at: Value| super::next_page(&serde_json::json!({ "nextPageTimestamp": at }), 50.0);
        assert_eq!(next(51.into()), Ok(Some(51.0)));
        assert_eq!(next(Value::Null), Ok(None));
        assert!(next(50.into()).is_err() && next(7.into()).is_err());
    }

    #[test]
    fn fight_settled_uses_relative_fight_times() {
        use super::fight_settled;
        let start = 1_760_000_000_000; // report começou (epoch ms)
        let now = start + 3 * 3_600_000;
        // o último fight vai até o fim do report e o report recebeu algo agora: ainda chegando
        assert!(!fight_settled((start, now - 1_000), 3 * 3_600_000 - 1_000, now));
        // fight com eventos do report bem depois dele: assentou
        assert!(fight_settled((start, now - 1_000), 3_600_000, now));
        // report parado há mais de 10 min: assentou mesmo sendo o último
        assert!(fight_settled((start, now - 11 * 60_000), 3 * 3_600_000 - 11 * 60_000, now));
    }

    use super::*;

    #[test]
    fn an_answer_without_events_is_an_error() {
        for mut page in [serde_json::json!({ "reportData": { "report": null } }), serde_json::json!({ "reportData": { "report": { "events": null } } }), Value::Null] {
            assert!(page_events(&mut page).is_err());
        }
        let mut page = serde_json::json!({ "reportData": { "report": { "events": { "data": [], "nextPageTimestamp": null } } } });
        assert!(page_events(&mut page).is_ok());
    }

    #[test]
    fn reads_the_codes_from_the_source_path() {
        assert_eq!(codes_of("wcl:abc12345"), vec!["abc12345"]);
        assert_eq!(codes_of("wcl:abc12345,def67890"), vec!["abc12345", "def67890"]);
        assert!(codes_of("wcl:").is_empty());
        assert!(codes_of("C:/logs/x.txt").is_empty());
    }

    fn wanted(fight_id: i64, slices: &[(i64, i64)], file: Option<PathBuf>) -> Wanted {
        Wanted { code: "abc".into(), fight_id, slices: slices.to_vec(), end_time: slices[slices.len() - 1].1, span: (0, 1_000_000_000), file, filter: events_filter(), kept: Mutex::default() }
    }

    /// API falsa: um evento por ms em [de, até] (o fim incluído, como no WCL), páginas de 7.
    fn fake_api(vars: &Value) -> Result<Value, String> {
        assert_eq!((vars["code"].as_str(), vars["filter"].as_str()), (Some("abc"), Some(events_filter().as_str())));
        let (from, to) = (vars["start"].as_f64().unwrap() as i64, vars["end"].as_i64().unwrap());
        let last = (from + 6).min(to);
        let data: Vec<Value> = (from..=last).map(|t| serde_json::json!({ "type": "damage", "timestamp": t, "amount": vars["fight"] })).collect();
        let next = if last < to { Some(last + 1) } else { None };
        Ok(serde_json::json!({ "reportData": { "report": { "events": { "data": data, "nextPageTimestamp": next } } } }))
    }

    fn times(events: &[Value]) -> Vec<i64> {
        events.iter().map(|e| e["timestamp"].as_i64().unwrap()).collect()
    }

    #[test]
    fn slices_join_in_order_without_the_shared_instant() {
        let (mut pages, mut got) = (0, Vec::new());
        feed(&[wanted(1, &[(0, 30), (30, 60), (60, 100)], None)], fake_api, |step| {
            match step {
                Fed::Page(_) => pages += 1,
                Fed::Fight(_, events) => got = times(events),
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(got, (0..=100).collect::<Vec<_>>());
        assert_eq!(pages, 5 + 5 + 6);
    }

    #[test]
    fn an_error_in_one_slice_fails_the_fight() {
        let api = |vars: &Value| if vars["start"].as_f64() >= Some(50.0) { Err("429".to_string()) } else { fake_api(vars) };
        assert_eq!(feed(&[wanted(1, &[(0, 50), (50, 100)], None)], api, |_| Ok(())).unwrap_err(), "429");
    }

    /// Fights do disco e da API misturados: os mesmos eventos e o mesmo arquivo; um arquivo estragado
    /// é baixado de novo, e a segunda vez não consulta nada.
    #[test]
    fn cached_and_downloaded_fights_mix() {
        let dir = std::env::temp_dir().join(format!("wipe-feed-test-{}", std::process::id()));
        let fights: Vec<Wanted> = (0..9).map(|i| wanted(i, &[(i * 1000, i * 1000 + 40), (i * 1000 + 40, i * 1000 + 90)], Some(dir.join(format!("fight-{i}.json.gz"))))).collect();
        for w in fights.iter().step_by(3) {
            let mut all = Vec::new();
            feed(&[wanted(w.fight_id, &w.slices, None)], fake_api, |step| {
                if let Fed::Fight(_, events) = step {
                    all = events.to_vec();
                }
                Ok(())
            })
            .unwrap();
            write_cached(w.file.as_deref().unwrap(), &all);
        }
        std::fs::write(fights[3].file.as_deref().unwrap(), b"nada").unwrap();
        for expected_queries in [7 * (6 + 8), 0] {
            let queries = std::sync::atomic::AtomicUsize::new(0);
            let mut got = Vec::new();
            feed(&fights, |vars| { queries.fetch_add(1, Ordering::Relaxed); fake_api(vars) }, |step| {
                if let Fed::Fight(i, events) = step {
                    assert!(events.iter().all(|e| e["amount"] == i as i64));
                    got.push((i as i64, times(events)));
                }
                Ok(())
            })
            .unwrap();
            assert_eq!(got, (0..9).map(|i| (i, (i * 1000..=i * 1000 + 90).collect())).collect::<Vec<(i64, Vec<i64>)>>());
            assert_eq!(queries.into_inner(), expected_queries);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// O fim de um report ao vivo não vai para o disco: refazer a análise não consulta nada de novo.
    #[test]
    fn a_fight_that_may_still_change_is_asked_for_once() {
        let dir = std::env::temp_dir().join(format!("wipe-live-test-{}", std::process::id()));
        let now = now_ms();
        let live = |i: i64| Wanted { span: (now - 60_000, now), end_time: 59_000, ..wanted(i, &[(0, 30), (30, 60)], Some(dir.join(format!("fight-{i}.json.gz")))) };
        let mut fights: Vec<Wanted> = (0..3).map(live).collect();
        for (expected_queries, n) in [(3 * 10, 3), (10, 4)] {
            fights.extend((fights.len() as i64..n).map(live));
            let queries = std::sync::atomic::AtomicUsize::new(0);
            let mut got = Vec::new();
            feed(&fights, |vars| { queries.fetch_add(1, Ordering::Relaxed); fake_api(vars) }, |step| {
                if let Fed::Fight(_, events) = step {
                    got.push(times(events));
                }
                Ok(())
            })
            .unwrap();
            assert_eq!(got, vec![(0..=60).collect::<Vec<_>>(); n as usize]);
            assert_eq!(queries.into_inner(), expected_queries);
        }
        assert!(!dir.exists(), "nada do que ainda muda vai para o disco");
    }

    /// Um erro no meio: os fights que desceram inteiros ficam no disco.
    #[test]
    fn an_error_keeps_the_whole_fights_on_disk() {
        let dir = std::env::temp_dir().join(format!("wipe-keep-test-{}", std::process::id()));
        let fights: Vec<Wanted> = (0..8).map(|i| wanted(i, &[(0, 20)], Some(dir.join(format!("fight-{i}.json.gz"))))).collect();
        let api = |vars: &Value| {
            if vars["fight"] == 5 {
                std::thread::sleep(std::time::Duration::from_millis(50));
                return Err("429".to_string());
            }
            fake_api(vars)
        };
        assert_eq!(feed(&fights, api, |_| Ok(())).unwrap_err(), "429");
        for w in &fights[..5] {
            assert_eq!(times(&read_cached(w.file.as_deref().unwrap()).unwrap()), (0..=20).collect::<Vec<_>>());
        }
        assert!(!fights[5].file.as_deref().unwrap().exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_bar_never_goes_back_and_moves_with_the_local_logs() {
        let mut seen = Vec::new();
        let mut bar = Bar::new(|at, total| seen.push((at, total)));
        bar.share = 1.0 / 3.0;
        bar.read(0.5);
        bar.fights = vec![0; 2];
        bar.show();
        (0..20).for_each(|_| bar.page(1));
        bar.read(0.4);
        bar.done(0);
        bar.read(1.0);
        bar.done(1);
        // a segunda passada recomeça os fights: a barra espera
        bar.fights = vec![0; 3];
        bar.show();
        assert_eq!(seen[0], (1666, BAR));
        assert!(seen.windows(2).all(|w| w[0].0 < w[1].0));
        assert_eq!(seen.last(), Some(&(BAR, BAR)));
    }

    /// O log do PC em outra thread: os pulls da noite, sem os repetidos entre os logs, e o andamento.
    #[test]
    fn local_logs_run_apart_and_an_unreadable_one_is_skipped() {
        let dir = std::env::temp_dir().join(format!("wipe-local-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log = |at: &str| format!("9/28/2026 {at}:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004\n9/28/2026 {at}:59.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,59000\n");
        let paths = [dir.join("a.txt"), dir.join("nao-existe.txt"), dir.join("b.txt")];
        std::fs::write(&paths[0], log("21:00")).unwrap();
        std::fs::write(&paths[2], log("21:00") + &log("21:10")).unwrap();
        let mut local = LocalLogs::start(paths.to_vec(), AnalyzeOptions::default(), (0, i64::MAX));
        let mut read = Vec::new();
        let night = local.wait(|part| read.push(part));
        assert_eq!(night.pulls.len(), 2);
        assert_eq!(night.logs, [paths[0].display().to_string(), paths[2].display().to_string()]);
        assert!(read.is_sorted() && read.last() == Some(&1.0));
        assert_eq!(local.wait(|_| unreachable!()).pulls.len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Contra a API de verdade (gasta ~80 pontos): o download em fatias com filtro traz os mesmos
    /// eventos, na mesma ordem, que o antigo (série, sem filtro, descarte depois).
    ///   $env:WCL_CLIENT_ID="..."; $env:WCL_CLIENT_SECRET="..."; $env:WCL_REPORT="<código>"
    ///   cargo test --lib wcl_source::tests::sliced_download_matches_the_serial_one -- --ignored --nocapture
    #[test]
    fn cached_events_read_back_the_same() {
        let dir = std::env::temp_dir().join(format!("wipe-cache-test-{}", std::process::id()));
        let file = dir.join("fight-1.json.gz");
        let events: Vec<Value> = (0..20_000).map(|t| serde_json::json!({ "type": "damage", "timestamp": t, "amount": t * 7, "sourceID": t % 20 })).collect();
        write_cached(&file, &events);
        assert_eq!(read_cached(&file).unwrap(), events);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_fight_that_grew_is_not_found_in_the_cache() {
        let dir = std::env::temp_dir().join(format!("wipe-grown-test-{}", std::process::id()));
        write_cached(&fight_file(&dir, 7, 5_000), &[serde_json::json!({ "timestamp": 1 })]);
        assert!(read_cached(&fight_file(&dir, 7, 5_000)).is_some());
        assert!(read_cached(&fight_file(&dir, 7, 9_000)).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    #[ignore]
    fn sliced_download_matches_the_serial_one() {
        let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("defina {k}"));
        let (id, secret, code) = (env("WCL_CLIENT_ID"), env("WCL_CLIENT_SECRET"), env("WCL_REPORT"));
        let q = |query: &str, vars: &Value| crate::wcl::graphql(&id, &secret, query, vars);
        let report = q(REPORT_QUERY, &serde_json::json!({ "code": code })).unwrap();
        let fight = report["reportData"]["report"]["fights"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["encounterID"].as_i64() > Some(0))
            .max_by_key(|f| f["endTime"].as_i64().unwrap() - f["startTime"].as_i64().unwrap())
            .unwrap()
            .clone();
        let (fid, start, end) = (fight["id"].as_i64().unwrap(), fight["startTime"].as_i64().unwrap(), fight["endTime"].as_i64().unwrap());

        let t = std::time::Instant::now();
        let mut serial = Vec::new();
        let mut from = Some(start as f64);
        while let Some(at) = from {
            let mut page = q(EVENTS_QUERY, &serde_json::json!({ "code": code, "fight": fid, "start": at, "end": end })).unwrap();
            let events = &mut page["reportData"]["report"]["events"];
            from = events["nextPageTimestamp"].as_f64();
            serial.extend(wipe_core::wcl::slim_events(events["data"].take().as_array().cloned().unwrap_or_default()));
        }
        let serial_ms = t.elapsed().as_millis();

        let t = std::time::Instant::now();
        let mut pages = 0;
        let mut sliced = Vec::new();
        let whole = Wanted { code, fight_id: fid, slices: event_slices(start, end), end_time: end, span: (0, 0), file: None, filter: events_filter(), kept: Mutex::default() };
        feed(&[whole], |vars| q(EVENTS_QUERY, vars), |step| {
            match step {
                Fed::Page(_) => pages += 1,
                Fed::Fight(_, events) => sliced = events.to_vec(),
            }
            Ok(())
        })
        .unwrap();
        let sliced_ms = t.elapsed().as_millis();

        println!("fight {fid} ({}s): série {serial_ms} ms, {} eventos | fatias {sliced_ms} ms, {pages} páginas, {} eventos", (end - start) / 1000, serial.len(), sliced.len());
        assert_eq!(serial.len(), sliced.len());
        assert!(serial == sliced, "eventos diferentes");
    }
}

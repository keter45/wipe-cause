//! Análise a partir do Warcraft Logs, sem o log no PC: baixa os eventos de cada fight de boss
//! pela API e passa para o `WclAnalyzer` do núcleo, um fight por vez (a noite inteira tem ~3
//! milhões de eventos; nada disso fica inteiro na memória). Cada fight vem em fatias de tempo
//! baixadas ao mesmo tempo, e o servidor já tira os tipos de evento que o motor não usa.
//!
//! Os eventos de fights já terminados não mudam: ficam no disco (gzip, só os campos que o
//! motor usa) para que reanalisar — regra ajustada, corte de mortes — não gaste os pontos da
//! API de novo. Guardamos os últimos reports abertos.

use crate::wcl::api_query;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde_json::Value;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use wipe_core::rules::RuleBook;
use wipe_core::wcl::{covered_by, event_slices, events_filter, is_short_wipe, raid_fights, slim_slice_page, WclAnalyzer};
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

/// O fight já pode ir para o disco? `span` = início e fim do report (epoch ms); `fight_end` é
/// relativo ao início do report, como todo tempo de fight no WCL. Assentou se o report tem eventos
/// depois dele, ou se o report não recebe nada há REPORT_IDLE_MS (log ao vivo parado).
/// O mesmo que `fightSettled` em src/web/wcl.ts.
fn fight_settled((start, end): (i64, i64), fight_end: i64, now: i64) -> bool {
    end - start - fight_end > SETTLED_AFTER_MS || now - end > REPORT_IDLE_MS
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Folga ao procurar a noite nos logs do PC.
const NIGHT_MARGIN_MS: i64 = 10 * 60_000;

/// Analisa a noite dos reports (um ou mais, da mesma raid), sempre pelo mais barato: o que
/// estiver num log deste PC sai do log; do Warcraft Logs só se baixa o que falta. Entre
/// reports, cada pull vem de uma fonte só (`dedupe`). `progress(feitos, total)` por fight.
pub fn analyze(
    app: &AppHandle,
    codes: &[&str],
    book: RuleBook,
    local_opts: &AnalyzeOptions,
    tz_hours: f64,
    mut progress: impl FnMut(u64, u64),
) -> Result<LogReport, String> {
    let death_cutoff = local_opts.death_cutoff;
    let mut analyzer = WclAnalyzer::new(book, death_cutoff, tz_hours);
    // (início, fim) de cada report, para saber se um fight já não muda
    let mut spans = Vec::new();
    for code in codes {
        let data = api_query(REPORT_QUERY, &serde_json::json!({ "code": code }))?;
        let report = &data["reportData"]["report"];
        if report.is_null() {
            return Err(pick(format!("Report {code} não encontrado no Warcraft Logs (ele é privado ou o código está errado)."), format!("Report {code} not found on Warcraft Logs (it's private or the code is wrong).")));
        }
        analyzer.add_report(report, None)?;
        spans.push((report["startTime"].as_i64().unwrap_or(0), report["endTime"].as_i64().unwrap_or(0)));
    }
    // o app é para raid: fights de masmorra (M+) nem entram
    let all = raid_fights(analyzer.fights());
    if all.is_empty() {
        return Err(pick("Nenhum boss nos reports.", "No bosses in the reports."));
    }

    // 1) o que já está num log do PC
    let from = all.iter().map(|f| f.abs_start).min().unwrap_or(0) - NIGHT_MARGIN_MS;
    let to = all.iter().map(|f| spans[f.report].0 + f.end_time).max().unwrap_or(0) + NIGHT_MARGIN_MS;
    let mut local_pulls: Vec<Pull> = Vec::new();
    let mut local_logs = Vec::new();
    let mut local_errors = Vec::new();
    for path in crate::logs::local_logs_between(app, from, to) {
        let Ok(r) = wipe_core::analyze_file(&path, local_opts, |_, _| {}) else { continue };
        let fresh: Vec<Pull> = r
            .pulls
            .into_iter()
            .filter(|p| p.start_ms >= from && p.start_ms <= to && !covered_by(&local_pulls, p.encounter_id, p.start_ms))
            .collect();
        if !fresh.is_empty() {
            local_logs.push(path.display().to_string());
            local_pulls.extend(fresh);
            local_errors = r.rule_errors;
        }
    }

    // 2) do Warcraft Logs, só os pulls que faltam (wipes curtos a análise descarta: nem baixa)
    let fights: Vec<_> = all.into_iter().filter(|f| !is_short_wipe(f) && !covered_by(&local_pulls, f.encounter_id, f.abs_start)).collect();
    let total = (fights.len() as u64 * 100).max(1);

    for (i, f) in fights.iter().enumerate() {
        let done = i as u64 * 100;
        progress(done, total);
        analyzer.begin_fight(f.report, f.id)?;
        let span = spans[f.report];
        feed_fight(app, &mut analyzer, codes[f.report], f.id, (f.start_time, f.end_time), span, |pages| progress(done + (pages * 8).min(95), total))?;
    }
    mark_used(app, codes);
    progress(total, total);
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
    Ok(r)
}

/// Eventos de um fight para o analisador (depois do `begin_*`): do disco, se já foram baixados;
/// senão da API (`on_page(páginas)`), guardando quando o fight não muda mais.
fn feed_fight(app: &AppHandle, analyzer: &mut WclAnalyzer, code: &str, fight_id: i64, (start_time, end_time): (i64, i64), span: (i64, i64), on_page: impl FnMut(u64)) -> Result<(), String> {
    let file = cache_dir(app, code).map(|d| d.join(format!("fight-{fight_id}.json.gz")));
    if let Some(events) = file.as_deref().and_then(read_cached) {
        analyzer.push_events(&events);
        return Ok(());
    }
    let all = download_fight(code, fight_id, (start_time, end_time), |vars| api_query(EVENTS_QUERY, vars), on_page)?;
    analyzer.push_events(&all);
    if let (Some(file), true) = (&file, fight_settled(span, end_time, now_ms())) {
        write_cached(file, &all);
    }
    Ok(())
}

/// Eventos enxutos de um fight, da API (`query(variáveis)` = resposta da `EVENTS_QUERY`).
fn download_fight(
    code: &str,
    fight_id: i64,
    (start_time, end_time): (i64, i64),
    query: impl Fn(&Value) -> Result<Value, String> + Sync,
    on_page: impl FnMut(u64),
) -> Result<Vec<Value>, String> {
    let filter = events_filter();
    let fetch = |from: f64, to: i64| -> Result<(Vec<Value>, Option<f64>), String> {
        let mut page = query(&serde_json::json!({ "code": code, "fight": fight_id, "start": from, "end": to, "filter": filter }))?;
        let events = &mut page["reportData"]["report"]["events"];
        let next = events["nextPageTimestamp"].as_f64();
        Ok((match events["data"].take() {
            Value::Array(v) => v,
            _ => Vec::new(),
        }, next))
    };
    download_slices(&event_slices(start_time, end_time), fetch, on_page)
}

/// Baixa as fatias de um fight ao mesmo tempo, cada uma página a página (`fetch(de, até)` =
/// eventos e próxima página), e junta os eventos enxutos na ordem. Num erro, as outras param.
fn download_slices(
    slices: &[(i64, i64)],
    fetch: impl Fn(f64, i64) -> Result<(Vec<Value>, Option<f64>), String> + Sync,
    mut on_page: impl FnMut(u64),
) -> Result<Vec<Value>, String> {
    let stop = AtomicBool::new(false);
    let (tx, rx) = mpsc::channel::<Result<(usize, Vec<Value>), String>>();
    let mut parts: Vec<Vec<Value>> = vec![Vec::new(); slices.len()];
    let mut error = None;
    std::thread::scope(|s| {
        for (i, &(start, end)) in slices.iter().enumerate() {
            let (tx, fetch, stop) = (tx.clone(), &fetch, &stop);
            let cut = (i + 1 < slices.len()).then_some(end);
            s.spawn(move || {
                let mut from = Some(start as f64);
                while let Some(t) = from {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    match fetch(t, end) {
                        Ok((data, next)) => {
                            from = next;
                            let _ = tx.send(Ok((i, slim_slice_page(data, cut))));
                        }
                        Err(e) => {
                            stop.store(true, Ordering::Relaxed);
                            let _ = tx.send(Err(e));
                            return;
                        }
                    }
                }
            });
        }
        drop(tx);
        let mut pages = 0u64;
        for msg in rx {
            match msg {
                Ok((i, data)) => {
                    parts[i].extend(data);
                    pages += 1;
                    on_page(pages);
                }
                Err(e) => {
                    error.get_or_insert(e);
                }
            }
        }
    });
    match error {
        Some(e) => Err(e),
        None => Ok(parts.concat()),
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
    feed_fight(app, &mut analyzer, code, fight_id, fight, span, |_| {})?;
    mark_used(app, &[code]);
    analyzer.replay().ok_or_else(|| pick("pull curto demais para o replay", "pull too short for the replay"))
}

#[cfg(test)]
mod tests {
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
    fn reads_the_codes_from_the_source_path() {
        assert_eq!(codes_of("wcl:abc12345"), vec!["abc12345"]);
        assert_eq!(codes_of("wcl:abc12345,def67890"), vec!["abc12345", "def67890"]);
        assert!(codes_of("wcl:").is_empty());
        assert!(codes_of("C:/logs/x.txt").is_empty());
    }

    /// API falsa: um evento por ms em [de, até] (o fim incluído, como no WCL), páginas de 7.
    fn fake_api(from: f64, to: i64) -> Result<(Vec<Value>, Option<f64>), String> {
        let from = from as i64;
        let last = (from + 6).min(to);
        let data = (from..=last).map(|t| serde_json::json!({ "type": "damage", "timestamp": t })).collect();
        Ok((data, (last < to).then_some((last + 1) as f64)))
    }

    #[test]
    fn slices_join_in_order_without_the_shared_instant() {
        let mut pages = 0;
        let all = download_slices(&[(0, 30), (30, 60), (60, 100)], fake_api, |p| pages = p).unwrap();
        let ts: Vec<i64> = all.iter().map(|e| e["timestamp"].as_i64().unwrap()).collect();
        assert_eq!(ts, (0..=100).collect::<Vec<_>>());
        assert_eq!(pages, 5 + 5 + 6);
    }

    #[test]
    fn an_error_in_one_slice_fails_the_fight() {
        let fetch = |from: f64, to: i64| if from >= 50.0 { Err("429".to_string()) } else { fake_api(from, to) };
        assert_eq!(download_slices(&[(0, 50), (50, 100)], fetch, |_| {}).unwrap_err(), "429");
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
        let sliced = download_fight(&code, fid, (start, end), |vars| q(EVENTS_QUERY, vars), |p| pages = p).unwrap();
        let sliced_ms = t.elapsed().as_millis();

        println!("fight {fid} ({}s): série {serial_ms} ms, {} eventos | fatias {sliced_ms} ms, {pages} páginas, {} eventos", (end - start) / 1000, serial.len(), sliced.len());
        assert_eq!(serial.len(), sliced.len());
        assert!(serial == sliced, "eventos diferentes");
    }
}

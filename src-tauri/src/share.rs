// Link de visualização: o próprio app (a mesma interface) servido deste PC, só para ver.
//
// Um servidor HTTP em 127.0.0.1 serve a interface embutida no app e uma rota `/api/invoke` que
// responde só aos comandos de leitura (histórico, replay de um pull da lista, regras, árvore de
// talentos, simulações salvas). Um túnel rápido do Cloudflare (`cloudflared`, baixado na primeira
// vez, sem conta) dá um endereço público https para o servidor. O link leva uma chave aleatória
// (`?k=`); sem ela a API não responde. Só funciona enquanto o app estiver aberto.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Seek};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tiny_http::{Header, Request, Response, Server, StatusCode};
use wipe_core::i18n::pick;

use crate::{history, rule_tuning, settings, share_gist, simc, talents, wcl_source};

/// Comandos que o visitante pode chamar: todos só leem.
const READ_ONLY: &[&str] = &["share_prefs_get", "live_status", "history_list", "history_load", "history_trends", "fight_replay", "rules_get", "rules_view_base", "talent_tree", "simc_saved_get", "ext_stats"];

struct Running {
    server: Arc<Server>,
    port: u16,
    key: String,
    tunnel: Option<Child>,
    url: Option<String>,
    /// link fixo no site do projeto (com o GitHub conectado)
    fixed: Option<String>,
    error: Option<String>,
}

static STATE: Mutex<Option<Running>> = Mutex::new(None);

/// Escolhas da tela de quem compartilha (src/lib/sharedPrefs.ts): note de cura, métricas do grupo,
/// cards recolhidos, parses. Só em memória; a tela manda de novo quando muda.
static PREFS: Mutex<Option<Value>> = Mutex::new(None);

#[tauri::command]
pub fn share_prefs_set(prefs: String) -> Result<(), String> {
    if prefs.len() > 8 * 1024 * 1024 {
        return Err("prefs too large".into()); // i18n-ignore: não é texto para o usuário
    }
    let v: Value = serde_json::from_str(&prefs).map_err(|e| e.to_string())?;
    if !v.is_object() {
        return Err("prefs must be an object".into()); // i18n-ignore: não é texto para o usuário
    }
    *PREFS.lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareStatus {
    active: bool,
    /// link público (túnel) com a chave
    url: Option<String>,
    /// o mesmo link neste PC (funciona mesmo se o túnel cair)
    local_url: Option<String>,
    /// link fixo (`<site>?v=<gist>`): o que vai para os outros, igual todo dia
    fixed_url: Option<String>,
    error: Option<String>,
}

fn status_of(state: &mut Option<Running>) -> ShareStatus {
    let Some(r) = state.as_mut() else {
        return ShareStatus { active: false, url: None, local_url: None, fixed_url: None, error: None };
    };
    // o túnel caiu: o link público para de funcionar
    if let Some(child) = r.tunnel.as_mut() {
        if let Ok(Some(_)) = child.try_wait() {
            r.tunnel = None;
            r.url = None;
            r.error = Some(pick(String::from("o túnel do Cloudflare caiu; desligue e ligue o link de novo"), String::from("the Cloudflare tunnel stopped; turn the link off and on again")));
        }
    }
    ShareStatus {
        active: true,
        url: r.url.as_ref().map(|u| format!("{u}/?k={}", r.key)),
        local_url: Some(format!("http://127.0.0.1:{}/?k={}", r.port, r.key)),
        fixed_url: r.fixed.clone(),
        error: r.error.clone(),
    }
}

/// O link que vai para os outros enquanto o link está ligado: o fixo, se houver; senão o do túnel.
pub fn public_link() -> Option<String> {
    let s = share_status();
    s.fixed_url.or(s.url)
}

#[tauri::command]
pub fn share_status() -> ShareStatus {
    status_of(&mut STATE.lock().unwrap_or_else(|e| e.into_inner()))
}

/// Liga o servidor e o túnel. Demora na primeira vez (baixa o cloudflared, ~60 MB).
#[tauri::command]
pub async fn share_start(app: AppHandle) -> Result<ShareStatus, String> {
    if !crate::settings::load(&app).experimental {
        return Err(pick(String::from("o link de visualização é experimental: destrave em Configurações → Sobre"), String::from("the viewing link is experimental: unlock it in Settings → About")));
    }
    settings::update(&app, |s| s.share_on = true)?;
    tauri::async_runtime::spawn_blocking(move || start(&app, true)).await.map_err(|e| e.to_string())?
}

/// "Gerar link novo": troca a chave e apaga o Gist; o link antigo (fixo ou não) para de funcionar.
#[tauri::command]
pub async fn share_new_link(app: AppHandle) -> Result<ShareStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let was_on = STATE.lock().unwrap_or_else(|e| e.into_inner()).is_some();
        stop();
        share_gist::delete(&app);
        let key = random_key()?;
        settings::update(&app, |s| s.share_key = Some(key))?;
        if was_on {
            start(&app, true)
        } else {
            Ok(share_status())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Recursos experimentais ligados neste PC?
#[tauri::command]
pub fn experimental_get(app: AppHandle) -> bool {
    crate::settings::load(&app).experimental
}

/// Liga ou desliga os recursos experimentais; desligar também derruba o link.
#[tauri::command]
pub fn experimental_set(app: AppHandle, enabled: bool) -> Result<(), String> {
    crate::settings::update(&app, |s| s.experimental = enabled)?;
    if !enabled {
        turn_off(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn share_stop(app: AppHandle) {
    turn_off(&app);
}

/// Desligado pelo usuário: não liga sozinho na próxima vez e o site passa a mostrar "offline".
fn turn_off(app: &AppHandle) {
    let _ = settings::update(app, |s| s.share_on = false);
    let key = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|r| r.fixed.is_some()).map(|r| r.key.clone());
    stop();
    if let Some(key) = key {
        let app = app.clone();
        std::thread::spawn(move || {
            let _ = share_gist::publish(&app, None, &key);
        });
    }
}

/// O app abriu: liga o link de novo se ele estava ligado (e os experimentais estão destravados).
pub fn autostart(app: &AppHandle) {
    let s = settings::load(app);
    if !(s.experimental && s.share_on) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = start(&app, true) {
            eprintln!("share autostart: {e}"); // i18n-ignore: só no terminal
        }
    });
}

/// O app vai fechar: derruba o túnel e avisa o site (offline), com pouco tempo de espera.
pub fn on_exit(app: &AppHandle) {
    let key = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|r| r.fixed.is_some()).map(|r| r.key.clone());
    stop();
    if let Some(key) = key {
        let app = app.clone();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = share_gist::publish(&app, None, &key);
            let _ = tx.send(());
        });
        let _ = rx.recv_timeout(Duration::from_secs(3));
    }
}

/// Desenvolvimento: `WIPE_DEV_SHARE=1` liga o link ao abrir o app, só neste PC (sem túnel; com
/// `=tunnel`, também pelo Cloudflare), e
/// escreve o endereço no terminal.
pub fn dev_autostart(app: &AppHandle) {
    if !cfg!(debug_assertions) || std::env::var_os("WIPE_DEV_SHARE").is_none() {
        return;
    }
    let app = app.clone();
    // `WIPE_DEV_SHARE=tunnel` abre também o túnel do Cloudflare
    let tunnel = std::env::var("WIPE_DEV_SHARE").is_ok_and(|v| v == "tunnel");
    std::thread::spawn(move || match start(&app, tunnel) {
        Ok(s) => eprintln!("WIPE_DEV_SHARE {} {} {}", s.local_url.unwrap_or_default(), s.url.unwrap_or_default(), s.error.unwrap_or_default()), // i18n-ignore: só no terminal de desenvolvimento
        Err(e) => eprintln!("WIPE_DEV_SHARE error: {e}"), // i18n-ignore: só no terminal de desenvolvimento
    });
}

/// Desliga tudo (também ao sair do app, para o túnel não ficar órfão).
pub fn stop() {
    if let Some(mut r) = STATE.lock().unwrap_or_else(|e| e.into_inner()).take() {
        r.server.unblock();
        if let Some(mut c) = r.tunnel.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

fn start(app: &AppHandle, tunnel: bool) -> Result<ShareStatus, String> {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if st.as_ref().is_some_and(|r| r.url.is_some()) {
            return Ok(status_of(&mut st));
        }
    }
    stop();
    let server = Arc::new(Server::http("127.0.0.1:0").map_err(|e| e.to_string())?);
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("no port")?; // i18n-ignore: não é texto para o usuário
    let key = persistent_key(app)?;
    {
        let (server, app, key) = (server.clone(), app.clone(), key.clone());
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let (app, key) = (app.clone(), key.clone());
                std::thread::spawn(move || handle(&app, &key, req));
            }
        });
    }
    *STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running { server, port, key: key.clone(), tunnel: None, url: None, fixed: None, error: None });

    if !tunnel {
        return Ok(share_status());
    }
    let tunnel = cloudflared(app).and_then(|exe| open_tunnel(&exe, port));
    // endereço novo do túnel no Gist: o link fixo continua o mesmo
    let fixed = match &tunnel {
        Ok((_, url)) => Some(share_gist::publish(app, Some(url), &key)),
        Err(_) => None,
    };
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = st.as_mut() {
        match tunnel {
            Ok((child, url)) => {
                r.tunnel = Some(child);
                r.url = Some(url);
            }
            // sem túnel o link deste PC continua valendo
            Err(e) => r.error = Some(e),
        }
        match fixed {
            Some(Ok(Some(id))) => r.fixed = Some(share_gist::fixed_url(&id)),
            // sem GitHub: só o link do túnel
            Some(Ok(None)) | None => {}
            Some(Err(e)) => r.error = Some(e),
        }
    }
    Ok(status_of(&mut st))
}

/// O GitHub foi conectado (ou desconectado) com o link ligado: grava o endereço atual no Gist já.
pub fn republish(app: &AppHandle) {
    let current = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|r| r.url.clone().map(|u| (u, r.key.clone())));
    let Some((url, key)) = current else { return };
    let fixed = share_gist::publish(app, Some(&url), &key);
    if let Some(r) = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        match fixed {
            Ok(id) => {
                r.fixed = id.map(|id| share_gist::fixed_url(&id));
                r.error = None;
            }
            Err(e) => r.error = Some(e),
        }
    }
}

/// A chave do link: a mesma de antes, ou uma nova na primeira vez.
fn persistent_key(app: &AppHandle) -> Result<String, String> {
    if let Some(k) = settings::load(app).share_key.filter(|k| k.len() >= 12) {
        return Ok(k);
    }
    let k = random_key()?;
    settings::update(app, |s| s.share_key = Some(k.clone()))?;
    Ok(k)
}

/// Chave curta do link: 12 letras e números (~71 bits), o bastante para ninguém adivinhar.
fn random_key() -> Result<String, String> {
    const ABC: &[u8] = b"abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut key = String::new();
    while key.len() < 12 {
        let mut b = [0u8; 16];
        getrandom::fill(&mut b).map_err(|e| e.to_string())?;
        // descarta o que daria viés no módulo
        let limit = 256 - 256 % ABC.len();
        key.extend(b.iter().filter(|&&x| (x as usize) < limit).map(|&x| ABC[x as usize % ABC.len()] as char));
    }
    key.truncate(12);
    Ok(key)
}

// ---------------------------------------------------------------- cloudflared

#[cfg(windows)]
const CLOUDFLARED: (&str, &str) = ("cloudflared.exe", "cloudflared-windows-amd64.exe");
#[cfg(not(windows))]
const CLOUDFLARED: (&str, &str) = ("cloudflared", "cloudflared-linux-amd64");

/// O executável do cloudflared: o instalado no sistema, senão o baixado para a pasta do app.
fn cloudflared(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("cloudflared");
    let exe = dir.join(CLOUDFLARED.0);
    if exe.exists() {
        return Ok(exe);
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let url = format!("https://github.com/cloudflare/cloudflared/releases/latest/download/{}", CLOUDFLARED.1); // i18n-ignore: não é texto para o usuário
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(300)).build();
    let resp = agent.get(&url).call().map_err(|e| pick(format!("não foi possível baixar o cloudflared: {e}"), format!("could not download cloudflared: {e}")))?;
    let tmp = dir.join("download.part");
    let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    std::io::copy(&mut resp.into_reader().take(200 * 1024 * 1024), &mut file).map_err(|e| e.to_string())?;
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&tmp, &exe).map_err(|e| e.to_string())?;
    Ok(exe)
}

/// Abre o túnel rápido (trycloudflare.com) e espera o endereço aparecer no log do cloudflared.
fn open_tunnel(exe: &PathBuf, port: u16) -> Result<(Child, String), String> {
    let mut cmd = Command::new(exe);
    cmd.args(["tunnel", "--no-autoupdate", "--url", &format!("http://127.0.0.1:{port}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()); // i18n-ignore: não é texto para o usuário
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| pick(format!("não foi possível abrir o cloudflared: {e}"), format!("could not start cloudflared: {e}")))?;
    #[cfg(windows)]
    die_with_app(&child);
    let stderr = child.stderr.take().ok_or("no stderr")?; // i18n-ignore: não é texto para o usuário
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut tx = Some(tx);
        // continua lendo depois do endereço, para o cloudflared não travar com o pipe cheio
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(url) = tunnel_url(&line) {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(url);
                }
            }
        }
    });
    match rx.recv_timeout(Duration::from_secs(40)) {
        Ok(url) => Ok((child, url)),
        Err(_) => {
            let _ = child.kill();
            Err(pick(String::from("o túnel do Cloudflare não respondeu; tente de novo"), String::from("the Cloudflare tunnel did not answer; try again")))
        }
    }
}

/// Põe o cloudflared num Job Object que o Windows fecha quando o app termina, mesmo se o app cair
/// ou for fechado à força: o túnel nunca fica rodando sozinho.
#[cfg(windows)]
fn die_with_app(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE};
    static JOB: OnceLock<usize> = OnceLock::new();
    // o handle do job fica aberto até o app sair; aí o Windows encerra os processos dele
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of_val(&info) as u32);
        job as usize
    });
    if job != 0 {
        unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle() as _) };
    }
}

fn tunnel_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let url: String = line[start..].chars().take_while(|c| c.is_ascii_alphanumeric() || "-.:/".contains(*c)).collect();
    (url.ends_with(".trycloudflare.com") && url != "https://api.trycloudflare.com").then_some(url) // i18n-ignore: não é texto para o usuário
}

// ---------------------------------------------------------------- HTTP

fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k.as_bytes(), v.as_bytes()).expect("valid header")
}

/// Wrapper sobre `Arc<Vec<u8>>` para servir respostas do cache sem `to_vec()` (zero cópia).
#[derive(Clone)]
struct SharedBytes(Arc<Vec<u8>>);

impl AsRef<[u8]> for SharedBytes {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

enum Body {
    Bytes(io::Cursor<Vec<u8>>),
    Shared(io::Cursor<SharedBytes>),
    File(std::fs::File),
    Empty,
}

impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Body::Bytes(c) => c.read(buf),
            Body::Shared(c) => c.read(buf),
            Body::File(f) => f.read(buf),
            Body::Empty => Ok(0),
        }
    }
}

fn accepts_gzip(value: &str) -> bool {
    for part in value.split(',') {
        let mut segs = part.split(';');
        let enc = segs.next().unwrap_or("").trim();
        if !enc.eq_ignore_ascii_case("gzip") {
            continue;
        }
        let mut q = 1.0f32;
        for param in segs {
            if let Some((k, v)) = param.split_once('=') {
                if k.trim().eq_ignore_ascii_case("q") {
                    q = v.trim().parse::<f32>().unwrap_or(0.0);
                }
            }
        }
        if q > 0.0 {
            return true;
        }
    }
    false
}

fn strip_weak(tag: &str) -> &str {
    let t = tag.trim();
    t.strip_prefix("W/").unwrap_or(t).trim()
}

/// RFC 9110 §13.1.2: comparação fraca para `If-None-Match` (suporta `"*"`, listas e `W/"..."`).
fn etag_matches(header_val: &str, etag: &str) -> bool {
    let target = strip_weak(etag);
    header_val.split(',').any(|cand| {
        let c = cand.trim();
        c == "*" || strip_weak(c) == target
    })
}

fn with_cors<R: Read>(mut r: Response<R>, cors: bool, site: &str) -> Response<R> {
    if cors {
        r.add_header(header("Access-Control-Allow-Origin", site));
        r.add_header(header("Access-Control-Expose-Headers", "ETag"));
        r.add_header(header("Vary", "Origin, Accept-Encoding"));
    }
    r
}

fn error_body_response(err: String, status: u16, cors: bool, site: &str) -> Response<Body> {
    let bytes = Value::String(err).to_string().into_bytes();
    let len = bytes.len();
    let r = Response::new(
        StatusCode(status),
        vec![
            header("Content-Type", "application/json"),
            header("Cache-Control", "no-store"), // i18n-ignore: não é texto para o usuário
            header("X-Content-Type-Options", "nosniff"),
            header("Referrer-Policy", "no-referrer"), // i18n-ignore: não é texto para o usuário
        ],
        Body::Bytes(io::Cursor::new(bytes)),
        Some(len),
        None,
    );
    with_cors(r, cors, site)
}

fn cacheable_headers(etag: &str, cors: bool, gzip_encoded: bool) -> Vec<Header> {
    let mut h = vec![
        header("Content-Type", "application/json"),
        header("ETag", etag),
        header("Cache-Control", "private, no-cache"), // i18n-ignore: não é texto para o usuário
        header("X-Content-Type-Options", "nosniff"),
        header("Referrer-Policy", "no-referrer"), // i18n-ignore: não é texto para o usuário
    ];
    if gzip_encoded {
        h.push(header("Content-Encoding", "gzip"));
    }
    if !cors {
        h.push(header("Vary", "Accept-Encoding"));
    }
    h
}

fn not_modified_response(etag: &str, cors: bool, site: &str) -> Response<Body> {
    let mut h = vec![
        header("ETag", etag),
        header("Cache-Control", "private, no-cache"), // i18n-ignore: não é texto para o usuário
        header("X-Content-Type-Options", "nosniff"),
        header("Referrer-Policy", "no-referrer"), // i18n-ignore: não é texto para o usuário
    ];
    if !cors {
        h.push(header("Vary", "Accept-Encoding"));
    }
    with_cors(Response::new(StatusCode(304), h, Body::Empty, Some(0), None), cors, site)
}

struct TrendsEntry {
    dir: PathBuf,
    stamp: Option<(u64, u64, u128)>,
    key: String,
    gz: Arc<Vec<u8>>,
    etag_base: String,
}

#[derive(Default)]
struct TrendsCache {
    entry: Mutex<Option<TrendsEntry>>,
    building: Mutex<()>,
}

fn trends_cache() -> &'static TrendsCache {
    static CACHE: OnceLock<TrendsCache> = OnceLock::new();
    CACHE.get_or_init(TrendsCache::default)
}

fn handle(app: &AppHandle, key: &str, mut req: Request) {
    let url = req.url().split('?').next().unwrap_or("/").to_string();
    if url == "/api/invoke" {
        // o site do projeto (link fixo) chama de outro domínio: só ele pode (CORS)
        let site = share_gist::site_origin();
        let cors = req.headers().iter().any(|h| h.field.equiv("origin") && h.value.as_str() == site);
        if req.method() == &tiny_http::Method::Options {
            let r = Response::new(StatusCode(if cors { 204 } else { 403 }), Vec::new(), Body::Empty, Some(0), None);
            let r = if cors {
                with_cors(r, true, &site)
                    .with_header(header("Access-Control-Allow-Methods", "POST"))
                    .with_header(header("Access-Control-Allow-Headers", "content-type, x-wipe-key, if-none-match"))
                    .with_header(header("Access-Control-Max-Age", "600"))
            } else {
                r
            };
            let _ = req.respond(r);
            return;
        }
        let ok = req.headers().iter().any(|h| h.field.equiv("x-wipe-key") && h.value.as_str() == key);
        let gzip = req.headers().iter().any(|h| h.field.equiv("accept-encoding") && accepts_gzip(h.value.as_str()));
        let if_none_match: Vec<String> = req.headers().iter().filter(|h| h.field.equiv("if-none-match")).map(|h| h.value.as_str().to_string()).collect();
        if !ok || req.method() != &tiny_http::Method::Post {
            let _ = req.respond(with_cors(Response::from_data(b"forbidden".to_vec()).with_status_code(403), cors, &site));
            return;
        }
        let mut body = String::new();
        let _ = req.as_reader().take(1024 * 1024).read_to_string(&mut body);
        let parsed = serde_json::from_str::<Value>(&body).map_err(|e| e.to_string());
        if let Ok(v) = parsed.as_ref() {
            match v.get("cmd").and_then(Value::as_str) {
                // a Evolução: centenas de MB de JSON; vai comprimida (zero cópia do Arc) e com ETag
                Some("history_trends") => {
                    let resp = match history::history_dir(app) {
                        Ok(dir) => serve_history_trends(&dir, trends_cache(), gzip, &if_none_match, cors, &site),
                        Err(e) => error_body_response(e, 400, cors, &site),
                    };
                    let _ = req.respond(resp);
                    return;
                }
                // Relatório salvo: passthrough direto do .json.gz (sem gunzip, DOM ou re-gzip) e ETag
                Some("history_load") => {
                    let resp = match v.get("args").and_then(|a| a.get("id")).and_then(Value::as_str) {
                        Some(id) => match history::history_dir(app) {
                            Ok(dir) => serve_history_load(&dir, id, gzip, &if_none_match, cors, &site),
                            Err(e) => error_body_response(e, 400, cors, &site),
                        },
                        None => error_body_response("missing id".into(), 400, cors, &site),
                    };
                    let _ = req.respond(resp);
                    return;
                }
                _ => {}
            }
        }
        let (status, text) = match parsed.and_then(|v| invoke(app, &v)) {
            Ok(v) => (200, v.to_string()),
            Err(e) => (400, Value::String(e).to_string()),
        };
        let _ = req.respond(with_cors(bytes_response(text.into_bytes(), "application/json", status, gzip), cors, &site));
        return;
    }
    let full = req.url().to_string();
    let _ = match asset(app, &full) {
        Some((bytes, mime)) => req.respond(bytes_response(bytes, &mime, 200, false)),
        None => req.respond(Response::from_string("not found").with_status_code(404)),
    };
}

/// Relatórios já conferidos por inteiro (caminho → tamanho e data do arquivo): a conferência custa um
/// gunzip e uma passada no JSON, então é feita uma vez por versão do arquivo.
#[derive(Default)]
struct CheckedReports {
    seen: Mutex<HashMap<PathBuf, (u64, u128)>>,
    checking: Mutex<()>,
}

fn checked_reports() -> &'static CheckedReports {
    static CHECKED: OnceLock<CheckedReports> = OnceLock::new();
    CHECKED.get_or_init(CheckedReports::default)
}

/// Confere que o arquivo aberto abre e é JSON (um arquivo estragado tem de dar erro aqui, não no navegador
/// de quem abriu o link) e volta ao começo dele. Devolve o JSON quando foi esta chamada que o leu.
fn check_report(checked: &CheckedReports, path: &Path, stamp: (u64, u128), file: &mut std::fs::File) -> Result<Option<String>, String> {
    let known = || checked.seen.lock().unwrap_or_else(|e| e.into_inner()).get(path) == Some(&stamp);
    if known() {
        return Ok(None);
    }
    // um visitante por vez confere; os outros esperam e aproveitam
    let _one = checked.checking.lock().unwrap_or_else(|e| e.into_inner());
    if known() {
        return Ok(None);
    }
    let mut json = String::new();
    flate2::read::GzDecoder::new(BufReader::new(&mut *file)).read_to_string(&mut json).map_err(|e| e.to_string())?;
    serde_json::from_str::<serde::de::IgnoredAny>(&json).map_err(|e| e.to_string())?;
    file.rewind().map_err(|e| e.to_string())?;
    // sem data confiável não dá para saber se o arquivo mudou: confere de novo na próxima
    if stamp.1 != 0 {
        checked.seen.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf(), stamp);
    }
    Ok(Some(json))
}

/// Serve um relatório salvo do histórico diretamente do arquivo `.json.gz`:
/// - na primeira vez de cada versão do arquivo, confere que ele está inteiro (`check_report`);
/// - com `Accept-Encoding: gzip`, envia os bytes comprimidos direto do disco (zero gunzip/DOM/re-gzip);
/// - sem `gzip`, descomprime direto para JSON bruto (zero DOM `serde_json::Value` + `to_string()`);
/// - suporta `ETag` + `If-None-Match` → `304 Not Modified`.
fn serve_history_load(dir: &Path, id: &str, gzip: bool, if_none_match: &[String], cors: bool, site: &str) -> Response<Body> {
    if !history::valid_id(id) {
        return error_body_response(history::missing_msg(), 400, cors, site);
    }
    let path = history::report_path(dir, id);
    let mut file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(_) => return error_body_response(history::missing_msg(), 400, cors, site),
    };
    let meta = match file.metadata() {
        Ok(m) => m,
        Err(e) => return error_body_response(e.to_string(), 400, cors, site),
    };
    let len = meta.len();
    let mtime_ns = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    let rep = if gzip { "gz" } else { "raw" };
    let etag = format!("\"hl-{id}-{len}-{mtime_ns:x}-{rep}\"");
    if if_none_match.iter().any(|v| etag_matches(v, &etag)) {
        return not_modified_response(&etag, cors, site);
    }
    let json = match check_report(checked_reports(), &path, (len, mtime_ns), &mut file) {
        Ok(j) => j,
        Err(e) => return error_body_response(e, 400, cors, site),
    };
    if gzip {
        let Ok(content_len) = usize::try_from(len) else {
            return error_body_response("history file too large".into(), 400, cors, site); // i18n-ignore: erro técnico da API
        };
        let r = Response::new(
            StatusCode(200),
            cacheable_headers(&etag, cors, true),
            Body::File(file),
            Some(content_len),
            None,
        )
        .with_chunked_threshold(usize::MAX);
        return with_cors(r, cors, site);
    }
    let json = match json {
        Some(j) => j.into_bytes(),
        None => {
            let mut raw = Vec::new();
            if let Err(e) = flate2::read::GzDecoder::new(BufReader::new(file)).read_to_end(&mut raw) {
                return error_body_response(e.to_string(), 400, cors, site);
            }
            raw
        }
    };
    let content_len = json.len();
    let r = Response::new(
        StatusCode(200),
        cacheable_headers(&etag, cors, false),
        Body::Bytes(io::Cursor::new(json)),
        Some(content_len),
        None,
    )
    .with_chunked_threshold(usize::MAX);
    with_cors(r, cors, site)
}

fn serve_history_trends(dir: &Path, cache: &TrendsCache, gzip: bool, if_none_match: &[String], cors: bool, site: &str) -> Response<Body> {
    let (gz, etag_base) = match trends_gz_in(dir, cache) {
        Ok(v) => v,
        Err(e) => return error_body_response(e, 400, cors, site),
    };
    let rep = if gzip { "gz" } else { "raw" };
    let etag = format!("\"{etag_base}-{rep}\"");
    if if_none_match.iter().any(|v| etag_matches(v, &etag)) {
        return not_modified_response(&etag, cors, site);
    }
    if gzip {
        let len = gz.len();
        let r = Response::new(
            StatusCode(200),
            cacheable_headers(&etag, cors, true),
            Body::Shared(io::Cursor::new(SharedBytes(gz))),
            Some(len),
            None,
        )
        .with_chunked_threshold(usize::MAX);
        return with_cors(r, cors, site);
    }
    use flate2::read::GzDecoder;
    let mut json = Vec::new();
    if let Err(e) = GzDecoder::new(io::Cursor::new(SharedBytes(gz))).read_to_end(&mut json) {
        return error_body_response(e.to_string(), 400, cors, site);
    }
    let len = json.len();
    let r = Response::new(
        StatusCode(200),
        cacheable_headers(&etag, cors, false),
        Body::Bytes(io::Cursor::new(json)),
        Some(len),
        None,
    )
    .with_chunked_threshold(usize::MAX);
    with_cors(r, cors, site)
}

/// A Evolução comprimida, guardada pelo carimbo do índice (sem `Path::exists` em cada log).
fn trends_gz_in(dir: &Path, cache: &TrendsCache) -> Result<(Arc<Vec<u8>>, String), String> {
    // caminho rápido: carimbo igual ao do cache (evita lock de build, leitura e parse do índice)
    if let Some(s) = history::index_stamp(dir) {
        if let Some(e) = cache.entry.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            if e.dir == dir && e.stamp == Some(s) {
                return Ok((e.gz.clone(), e.etag_base.clone()));
            }
        }
    }
    // um visitante por vez monta a resposta; os outros esperam e levam a pronta
    let _one = cache.building.lock().unwrap_or_else(|e| e.into_inner());
    let stamp = history::index_stamp(dir);
    if let Some(s) = stamp {
        if let Some(e) = cache.entry.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            if e.dir == dir && e.stamp == Some(s) {
                return Ok((e.gz.clone(), e.etag_base.clone()));
            }
        }
    }
    let key = history::trends_key_in(dir)?;
    let stamp_after = history::index_stamp(dir);
    if let Some(e) = cache.entry.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        let same_gen = matches!((e.stamp, stamp_after), (Some(a), Some(b)) if a.0 == b.0);
        if e.dir == dir && e.key == key && same_gen {
            e.stamp = stamp_after;
            return Ok((e.gz.clone(), e.etag_base.clone()));
        }
    }
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    let json = history::trends_json_in(dir)?;
    // nível padrão: ~15% menor que o rápido; o custo fica só na primeira montagem (vai para o cache)
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    let gz = Arc::new(enc.finish().map_err(|e| e.to_string())?);
    let digest = Sha256::digest(gz.as_slice());
    let hash_hex = format!("{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}", digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]);
    let etag_base = format!("tr-{hash_hex}-{}", gz.len());
    *cache.entry.lock().unwrap_or_else(|e| e.into_inner()) = Some(TrendsEntry {
        dir: dir.to_path_buf(),
        stamp: stamp_after,
        key,
        gz: gz.clone(),
        etag_base: etag_base.clone(),
    });
    Ok((gz, etag_base))
}

fn bytes_response(bytes: Vec<u8>, mime: &str, status: u16, gzip: bool) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut extra = vec![header("Cache-Control", "no-store"), header("X-Content-Type-Options", "nosniff"), header("Referrer-Policy", "no-referrer")]; // i18n-ignore: não é texto para o usuário
    let bytes = if gzip && bytes.len() > 16 * 1024 {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        if enc.write_all(&bytes).is_ok() {
            extra.push(header("Content-Encoding", "gzip"));
            enc.finish().unwrap_or(bytes)
        } else {
            bytes
        }
    } else {
        bytes
    };
    let mut r = Response::from_data(bytes).with_status_code(status).with_header(header("Content-Type", mime));
    for h in extra {
        r.add_header(h);
    }
    r
}

/// A interface embutida no app (no `tauri dev`, pega do servidor do Vite).
fn asset(app: &AppHandle, full: &str) -> Option<(Vec<u8>, String)> {
    let url = full.split('?').next().unwrap_or("/");
    let path = if url == "/" { "/index.html" } else { url };
    if path.contains("..") {
        return None;
    }
    // `tauri dev`: a interface atual vem do Vite (a embutida pode ser de um build antigo)
    if tauri::is_dev() {
        if let Some(found) = vite(app, full) {
            return Some(found);
        }
    }
    let resolver = app.asset_resolver();
    // rota da SPA (sem extensão): a página
    let found = resolver.get(path.to_string()).or_else(|| (!path.rsplit('/').next().unwrap_or("").contains('.')).then(|| resolver.get("/index.html".into())).flatten());
    found.map(|a| (a.bytes, a.mime_type))
}

fn vite(app: &AppHandle, full: &str) -> Option<(Vec<u8>, String)> {
    let dev = app.config().build.dev_url.clone()?;
    // o Vite precisa da query (`?v=`, `?url`, `?import`)
    let r = ureq::get(dev.join(full.trim_start_matches('/')).ok()?.as_str()).call().ok()?;
    let mime = r.content_type().to_string();
    let mut data = Vec::new();
    r.into_reader().take(64 * 1024 * 1024).read_to_end(&mut data).ok()?;
    Some((data, mime))
}

// ---------------------------------------------------------------- comandos

fn invoke(app: &AppHandle, body: &Value) -> Result<Value, String> {
    let cmd = body.get("cmd").and_then(Value::as_str).unwrap_or("");
    let args = body.get("args").cloned().unwrap_or(Value::Null);
    if !READ_ONLY.contains(&cmd) {
        return Err(pick(String::from("link só para ver: isso só funciona no app de quem compartilhou"), String::from("view-only link: this only works in the sharer's app")));
    }
    let s = |k: &str| args.get(k).and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("missing {k}"));
    let n = |k: &str| args.get(k).and_then(Value::as_u64).ok_or_else(|| format!("missing {k}"));
    use tauri::async_runtime::block_on as block;
    let app = app.clone();
    match cmd {
        "share_prefs_get" => Ok(PREFS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_else(|| serde_json::json!({}))),
        "live_status" => json(Ok(crate::live::live_status())),
        "history_list" => json(history::history_list(app)),
        "history_load" => history::history_load(app, s("id")?),
        "history_trends" => json(block(history::history_trends(app))),
        "fight_replay" => {
            let path = s("path")?;
            if !replay_allowed(&app, &path) {
                return Err("not allowed".into());
            }
            let tz = args.get("tzHours").and_then(Value::as_f64);
            json(block(crate::fight_replay(app, path, n("offset")?, tz)))
        }
        "rules_get" => json(Ok(rule_tuning::rules_get(app, n("encounterId")? as u32, s("name").unwrap_or_default()))),
        "rules_view_base" => json(Ok(rule_tuning::rules_view_base(app))),
        "talent_tree" => json(block(talents::talent_tree(app, n("specId")? as u32))),
        "simc_saved_get" => json(simc::simc_saved_get(app, s("key")?)),
        "ext_stats" => block(crate::extstats::ext_stats(app, s("source")?, args.get("params").cloned().unwrap_or(Value::Null))),
        _ => Err("unknown command".into()),
    }
}

fn json<T: Serialize>(v: Result<T, String>) -> Result<Value, String> {
    v.and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
}

/// O replay relê o log: só os combat logs das noites do histórico (ou das pastas deles) e os reports
/// do Warcraft Logs que já estão lá (o login do WCL é de quem compartilhou).
fn replay_allowed(app: &AppHandle, path: &str) -> bool {
    let codes = wcl_source::codes_of(path);
    let known: Vec<String> = history::history_list(app.clone()).unwrap_or_default().into_iter().map(|e| e.log_path).collect();
    if codes.is_empty() {
        return log_allowed(path, &known, crate::logs::current_dir(app).0.as_deref());
    }
    codes.iter().all(|c| known.iter().any(|k| wcl_source::codes_of(k).contains(c)))
}

/// O caminho vem de quem abriu o link: não pode apontar para outra pasta do PC nem para outra máquina
/// da rede (`\\\\servidor\\...`, que entregaria o login do Windows). Vale o log de uma noite do histórico,
/// um combat log da mesma pasta (a noite juntou mais de um), ou da pasta de logs e subpastas diretas.
fn log_allowed(path: &str, known: &[String], logs_dir: Option<&std::path::Path>) -> bool {
    let norm = |p: &str| p.replace('/', "\\").to_lowercase();
    let wanted = norm(path);
    if known.iter().any(|k| norm(k) == wanted) {
        return true;
    }
    let Some((dir, name)) = wanted.rsplit_once('\\') else { return false };
    if !crate::logs::is_combat_log(name) || name.contains(':') || dir.split('\\').any(|c| c == "..") {
        return false;
    }
    let logs = logs_dir.map(|d| norm(&d.to_string_lossy())).map(|d| d.trim_end_matches('\\').to_string()).filter(|d| !d.is_empty());
    let in_logs = logs.is_some_and(|l| dir == l || dir.rsplit_once('\\').is_some_and(|(parent, _)| parent == l));
    in_logs || known.iter().any(|k| norm(k).rsplit_once('\\').is_some_and(|(d, _)| d == dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_replay_only_opens_logs_of_the_history() {
        let known = [String::from(r"D:\WoW\_retail_\Logs\WoWCombatLog-120726_200000.txt"), "wcl:abc".into(), r"E:\guilda\noite.txt".into()];
        let logs = std::path::Path::new(r"D:\WoW\_retail_\Logs");
        let ok = |p: &str| log_allowed(p, &known, Some(logs));
        // a noite do histórico (com qualquer nome), outra da mesma pasta e as cópias numa subpasta
        assert!(ok(r"d:\wow\_RETAIL_\Logs\WoWCombatLog-120726_200000.txt"));
        assert!(ok(r"E:\guilda\noite.txt"));
        assert!(ok("D:/WoW/_retail_/Logs/WoWCombatLog-120826_200000.txt"));
        assert!(ok(r"D:\WoW\_retail_\Logs\warcraftlogsarchive\Archive-WoWCombatLog-1.txt"));
        for bad in [
            r"\\servidor\pasta\WoWCombatLog-1.txt",
            r"C:\Users\x\WoWCombatLog-1.txt",
            r"D:\WoW\_retail_\Logs\..\WoWCombatLog-1.txt",
            r"D:\WoW\_retail_\Logs\..\WoWCombatLog-1.txt\..\WoWCombatLog-2.txt",
            r"D:\WoW\_retail_\Logs\a\b\WoWCombatLog-1.txt",
            r"D:\WoW\_retail_\Logs\Config.wtf",
            r"D:\WoW\_retail_\Logs\segredo.txt:WoWCombatLog.txt",
            r"E:\guilda\outra.txt",
            "WoWCombatLog-1.txt",
            "",
        ] {
            assert!(!ok(bad), "{bad}");
        }
        // sem pasta de logs, valem só as do histórico
        assert!(log_allowed(r"D:\WoW\_retail_\Logs\WoWCombatLog-2.txt", &known, None));
        assert!(!log_allowed(r"C:\WoWCombatLog-2.txt", &[], None));
    }

    fn fixture_report() -> wipe_core::LogReport {
        let log = Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates/wipe-core/tests/fixtures/twin-fangs.txt");
        wipe_core::analyze_file(&log, &wipe_core::AnalyzeOptions::default(), |_, _| {}).unwrap()
    }

    fn start_test_server(dir: PathBuf, key: String) -> (String, Arc<Server>) {
        let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let cache = Arc::new(TrendsCache::default());
        let srv = server.clone();
        std::thread::spawn(move || {
            for mut req in srv.incoming_requests() {
                let dir = dir.clone();
                let key = key.clone();
                let cache = cache.clone();
                std::thread::spawn(move || {
                    let site = share_gist::site_origin();
                    let cors = req.headers().iter().any(|h| h.field.equiv("origin") && h.value.as_str() == site);
                    if req.method() == &tiny_http::Method::Options {
                        let r = Response::new(StatusCode(if cors { 204 } else { 403 }), Vec::new(), Body::Empty, Some(0), None);
                        let r = if cors {
                            with_cors(r, true, &site)
                                .with_header(header("Access-Control-Allow-Methods", "POST"))
                                .with_header(header("Access-Control-Allow-Headers", "content-type, x-wipe-key, if-none-match"))
                                .with_header(header("Access-Control-Max-Age", "600"))
                        } else {
                            r
                        };
                        let _ = req.respond(r);
                        return;
                    }
                    let ok = req.headers().iter().any(|h| h.field.equiv("x-wipe-key") && h.value.as_str() == key);
                    if !ok || req.method() != &tiny_http::Method::Post {
                        let _ = req.respond(with_cors(Response::from_data(b"forbidden".to_vec()).with_status_code(403), cors, &site));
                        return;
                    }
                    let gzip = req.headers().iter().any(|h| h.field.equiv("accept-encoding") && accepts_gzip(h.value.as_str()));
                    let inm: Vec<String> = req.headers().iter().filter(|h| h.field.equiv("if-none-match")).map(|h| h.value.as_str().to_string()).collect();
                    let mut body = String::new();
                    let _ = req.as_reader().take(1024 * 1024).read_to_string(&mut body);
                    let v: Value = serde_json::from_str(&body).unwrap();
                    let resp = match v.get("cmd").and_then(Value::as_str) {
                        Some("history_trends") => serve_history_trends(&dir, &cache, gzip, &inm, cors, &site),
                        Some("history_load") => match v.get("args").and_then(|a| a.get("id")).and_then(Value::as_str) {
                            Some(id) => serve_history_load(&dir, id, gzip, &inm, cors, &site),
                            None => error_body_response("missing id".into(), 400, cors, &site),
                        },
                        _ => error_body_response("unknown command".into(), 400, cors, &site),
                    };
                    let _ = req.respond(resp);
                });
            }
        });
        (format!("127.0.0.1:{port}"), server)
    }

    /// Cliente HTTP/1.1 mínimo para inspecionar bytes crus (sem descompressão automática do ureq).
    fn raw_post(addr: &str, method: &str, extra_headers: &[(&str, &str)], body: &str) -> (u16, Vec<(String, String)>, Vec<u8>) {
        use std::io::Write;
        use std::net::TcpStream;
        let mut s = TcpStream::connect(addr).unwrap();
        let mut req = format!("{method} /api/invoke HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n", body.len());
        for (k, v) in extra_headers {
            req.push_str(&format!("{k}: {v}\r\n"));
        }
        req.push_str("\r\n");
        req.push_str(body);
        s.write_all(req.as_bytes()).unwrap();
        let mut raw = Vec::new();
        s.read_to_end(&mut raw).unwrap();
        let sep = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("http header separator");
        let head = std::str::from_utf8(&raw[..sep]).unwrap();
        let mut lines = head.split("\r\n");
        let status: u16 = lines.next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
        let headers = lines
            .filter_map(|l| l.split_once(':').map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())))
            .collect();
        (status, headers, raw[sep + 4..].to_vec())
    }

    fn hdr<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
        headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn gzip_of(bytes: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(bytes).unwrap();
        enc.finish().unwrap()
    }

    fn gunzip(bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(bytes).read_to_end(&mut out).unwrap();
        out
    }

    #[test]
    fn accepts_gzip_respects_qvalues() {
        assert!(accepts_gzip("gzip"));
        assert!(accepts_gzip("br, gzip, deflate"));
        assert!(accepts_gzip("deflate, GZIP;q=0.5"));
        assert!(accepts_gzip("gzip;q=1.0"));
        assert!(!accepts_gzip("gzip;q=0"));
        assert!(!accepts_gzip("gzip; q=0.000"));
        assert!(!accepts_gzip("br, deflate"));
        assert!(!accepts_gzip(""));
    }

    #[test]
    fn etag_matches_handles_weak_lists_and_wildcard() {
        assert!(etag_matches("\"abc\"", "\"abc\""));
        assert!(etag_matches("W/\"abc\"", "\"abc\""));
        assert!(etag_matches("\"abc\"", "W/\"abc\""));
        assert!(etag_matches("\"x\", W/\"abc\", \"y\"", "\"abc\""));
        assert!(etag_matches("*", "\"abc\""));
        assert!(!etag_matches("\"ab\"", "\"abc\""));
        assert!(!etag_matches("\"abcd\"", "\"abc\""));
        assert!(!etag_matches("", "\"abc\""));
    }

    #[test]
    fn history_load_passthrough_raw_etag_errors_and_cors() {
        let dir = crate::store::test_dir("share-history-load");
        let report = fixture_report();
        history::test_save_in(&dir, &report, r"C:\logs\night1.txt").unwrap();
        let id = history::entry_id(r"C:\logs\night1.txt");
        let expected_json = history::test_load_in(&dir, &id).unwrap();
        let disk_gz = std::fs::read(history::report_path(&dir, &id)).unwrap();
        let key = "testkey12345";
        let (addr, server) = start_test_server(dir.clone(), key.into());
        let body = serde_json::json!({ "cmd": "history_load", "args": { "id": id } }).to_string();

        // 1. Gzip client gets exact raw .json.gz bytes from disk + ETag
        let (st, h, raw) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip, deflate")], &body);
        assert_eq!(st, 200);
        assert_eq!(hdr(&h, "content-encoding"), Some("gzip"));
        assert_eq!(hdr(&h, "content-type"), Some("application/json"));
        assert_eq!(hdr(&h, "content-length"), Some(disk_gz.len().to_string().as_str()));
        assert_eq!(hdr(&h, "cache-control"), Some("private, no-cache"));
        assert_eq!(hdr(&h, "vary"), Some("Accept-Encoding"));
        let etag_gz = hdr(&h, "etag").expect("etag header").to_string();
        assert_eq!(raw, disk_gz, "must serve exact .json.gz bytes without re-compression");
        let decoded: Value = serde_json::from_slice(&gunzip(&raw)).unwrap();
        assert_eq!(decoded, expected_json);

        // 2. Non-gzip client gets raw decompressed JSON matching history::load
        let (st, h, raw) = raw_post(&addr, "POST", &[("x-wipe-key", key)], &body);
        assert_eq!(st, 200);
        assert!(hdr(&h, "content-encoding").is_none());
        assert_eq!(hdr(&h, "cache-control"), Some("private, no-cache"));
        let etag_raw = hdr(&h, "etag").expect("etag header").to_string();
        assert_ne!(etag_gz, etag_raw);
        let decoded: Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(decoded, expected_json);

        // 3. Matching If-None-Match (exact, weak, list, wildcard) -> 304 empty body
        for inm in [etag_gz.as_str(), &format!("W/{etag_gz}"), &format!("\"other\", {etag_gz}"), "*"] {
            let (st, h, raw) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", inm)], &body);
            assert_eq!(st, 304, "inm={inm}");
            assert!(raw.is_empty(), "304 body must be empty");
            assert_eq!(hdr(&h, "etag"), Some(etag_gz.as_str()));
            assert_eq!(hdr(&h, "cache-control"), Some("private, no-cache"));
        }

        // 4. Mismatched If-None-Match -> 200 full body
        let (st, _, raw) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", "\"stale\"")], &body);
        assert_eq!(st, 200);
        assert_eq!(raw, disk_gz);

        // 5. CORS headers & preflight allow if-none-match and expose ETag
        let site = share_gist::site_origin();
        let (st, h, _) = raw_post(&addr, "OPTIONS", &[("Origin", &site)], "");
        assert_eq!(st, 204);
        assert!(hdr(&h, "access-control-allow-headers").unwrap().contains("if-none-match"));
        assert_eq!(hdr(&h, "access-control-expose-headers"), Some("ETag"));
        let (st, h, _) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("Origin", &site), ("If-None-Match", &etag_gz)], &body);
        assert_eq!(st, 304);
        assert_eq!(hdr(&h, "access-control-allow-origin"), Some(site.as_str()));
        assert_eq!(hdr(&h, "access-control-expose-headers"), Some("ETag"));
        assert_eq!(hdr(&h, "vary"), Some("Origin, Accept-Encoding"));

        // 6. Auth rejection
        let (st, _, _) = raw_post(&addr, "POST", &[("x-wipe-key", "wrong")], &body);
        assert_eq!(st, 403);

        // 7. Invalid IDs / path traversal / missing ID / nonexistent ID -> 400
        for bad_body in [
            serde_json::json!({ "cmd": "history_load", "args": {} }).to_string(),
            serde_json::json!({ "cmd": "history_load", "args": { "id": format!("../{id}") } }).to_string(),
            serde_json::json!({ "cmd": "history_load", "args": { "id": format!("{id}.json.gz") } }).to_string(),
            serde_json::json!({ "cmd": "history_load", "args": { "id": "" } }).to_string(),
            serde_json::json!({ "cmd": "history_load", "args": { "id": "0000000000000000" } }).to_string(),
        ] {
            let (st, _, _) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip")], &bad_body);
            assert_eq!(st, 400, "body={bad_body}");
        }

        // 8. Corrupt .json.gz -> 400 for both gzip and non-gzip clients
        let bad_id = "abcdef0123456789";
        let bad_body = serde_json::json!({ "cmd": "history_load", "args": { "id": bad_id } }).to_string();
        std::fs::write(history::report_path(&dir, bad_id), b"not a valid gzip file at all").unwrap();
        let (st_gz, _, _) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip")], &bad_body);
        let (st_raw, _, _) = raw_post(&addr, "POST", &[("x-wipe-key", key)], &bad_body);
        assert_eq!(st_gz, 400);
        assert_eq!(st_raw, 400);

        // 9. Truncated, bit-flipped or non-JSON files -> 400 too, even after a good version was served
        let mut flipped = disk_gz.clone();
        let crc = flipped.len() - 6;
        flipped[crc] ^= 0xff;
        for (n, bytes) in [disk_gz[..disk_gz.len() / 2].to_vec(), flipped, gzip_of(b"{\"pulls\":[1,")].into_iter().enumerate() {
            for (from, enc) in ["gzip", "identity"].into_iter().enumerate() {
                let id = format!("{:016x}", 0xbad0 + n * 2 + from);
                let body = serde_json::json!({ "cmd": "history_load", "args": { "id": id } }).to_string();
                let path = history::report_path(&dir, &id);
                let post = || raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", enc)], &body).0;
                // data explícita: duas gravações seguidas podem cair no mesmo tique do relógio
                let write = |bytes: &[u8], secs: u64| {
                    std::fs::write(&path, bytes).unwrap();
                    let f = std::fs::File::options().write(true).open(&path).unwrap();
                    f.set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_000 + secs)).unwrap();
                };
                write(&disk_gz, 1);
                assert_eq!((post(), post()), (200, 200));
                write(&bytes, 2);
                assert_eq!((post(), post()), (400, 400), "case {n} {enc}");
                write(&disk_gz, 3);
                assert_eq!(post(), 200);
            }
        }

        server.unblock();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn history_trends_zero_copy_etag_concurrency_and_invalidation() {
        let dir = crate::store::test_dir("share-history-trends");
        let report = fixture_report();
        history::test_save_in(&dir, &report, r"C:\nonexistent\night1.txt").unwrap();
        let id1 = history::entry_id(r"C:\nonexistent\night1.txt");
        let key = "testkey12345";
        let (addr, server) = start_test_server(dir.clone(), key.into());
        let body = serde_json::json!({ "cmd": "history_trends", "args": {} }).to_string();

        // 1. Gzip + raw match trends_json_in
        let expected_str = history::trends_json_in(&dir).unwrap();
        let expected_val: Value = serde_json::from_str(&expected_str).unwrap();

        let (st, h, raw_gz) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip")], &body);
        assert_eq!(st, 200);
        assert_eq!(hdr(&h, "content-encoding"), Some("gzip"));
        assert_eq!(hdr(&h, "cache-control"), Some("private, no-cache"));
        let etag1 = hdr(&h, "etag").expect("etag").to_string();
        assert_eq!(serde_json::from_slice::<Value>(&gunzip(&raw_gz)).unwrap(), expected_val);

        let (st, h, raw_plain) = raw_post(&addr, "POST", &[("x-wipe-key", key)], &body);
        assert_eq!(st, 200);
        assert!(hdr(&h, "content-encoding").is_none());
        let etag1_raw = hdr(&h, "etag").expect("etag").to_string();
        assert_ne!(etag1, etag1_raw);
        assert_eq!(serde_json::from_slice::<Value>(&raw_plain).unwrap(), expected_val);

        // 2. 304 Not Modified on matching ETag
        let (st, _, raw304) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", &etag1)], &body);
        assert_eq!(st, 304);
        assert!(raw304.is_empty());

        // 3. Pinning does NOT invalidate cache or ETag
        history::test_set_pinned_in(&dir, &id1, true).unwrap();
        let (st, _, raw304_pin) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", &etag1)], &body);
        assert_eq!(st, 304);
        assert!(raw304_pin.is_empty());

        // 4. 20 concurrent requests succeed with identical payload & ETag
        std::thread::scope(|s| {
            for _ in 0..20 {
                let addr = &addr;
                let body = &body;
                let etag1 = &etag1;
                let raw_gz = &raw_gz;
                s.spawn(move || {
                    let (st, h, got) = raw_post(addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip")], body);
                    assert_eq!(st, 200);
                    assert_eq!(hdr(&h, "etag"), Some(etag1.as_str()));
                    assert_eq!(&got, raw_gz);
                });
            }
        });

        // 5. Saving a second night immediately invalidates cache & changes ETag
        history::test_save_in(&dir, &report, r"C:\nonexistent\night2.txt").unwrap();
        let (st, h, raw2) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", &etag1)], &body);
        assert_eq!(st, 200);
        let etag2 = hdr(&h, "etag").expect("etag").to_string();
        assert_ne!(etag1, etag2);
        let v2: Value = serde_json::from_slice(&gunzip(&raw2)).unwrap();
        assert_eq!(v2.as_array().unwrap().len(), 2);

        // 6. Deleting night1 invalidates cache & changes ETag
        history::test_delete_in(&dir, &id1).unwrap();
        let (st, h, raw3) = raw_post(&addr, "POST", &[("x-wipe-key", key), ("Accept-Encoding", "gzip"), ("If-None-Match", &etag2)], &body);
        assert_eq!(st, 200);
        let etag3 = hdr(&h, "etag").expect("etag").to_string();
        assert_ne!(etag2, etag3);
        let v3: Value = serde_json::from_slice(&gunzip(&raw3)).unwrap();
        assert_eq!(v3.as_array().unwrap().len(), 1);

        server.unblock();
        std::fs::remove_dir_all(&dir).ok();
    }
}

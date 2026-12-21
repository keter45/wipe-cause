// Link de visualização: o próprio app (a mesma interface) servido deste PC, só para ver.
//
// Um servidor HTTP em 127.0.0.1 serve a interface embutida no app e uma rota `/api/invoke` que
// responde só aos comandos de leitura (histórico, replay de um pull da lista, regras, árvore de
// talentos, simulações salvas). Um túnel rápido do Cloudflare (`cloudflared`, baixado na primeira
// vez, sem conta) dá um endereço público https para o servidor. O link leva uma chave aleatória
// (`?k=`); sem ela a API não responde. Só funciona enquanto o app estiver aberto.

use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tiny_http::{Header, Request, Response, Server};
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

fn handle(app: &AppHandle, key: &str, mut req: Request) {
    let url = req.url().split('?').next().unwrap_or("/").to_string();
    if url == "/api/invoke" {
        // o site do projeto (link fixo) chama de outro domínio: só ele pode (CORS)
        let site = share_gist::site_origin();
        let cors = req.headers().iter().any(|h| h.field.equiv("origin") && h.value.as_str() == site);
        let with_cors = |r: Response<std::io::Cursor<Vec<u8>>>| if cors { r.with_header(header("Access-Control-Allow-Origin", &site)).with_header(header("Vary", "Origin")) } else { r };
        if req.method() == &tiny_http::Method::Options {
            let r = Response::from_data(Vec::new()).with_status_code(if cors { 204 } else { 403 });
            let r = if cors { with_cors(r).with_header(header("Access-Control-Allow-Methods", "POST")).with_header(header("Access-Control-Allow-Headers", "content-type, x-wipe-key")).with_header(header("Access-Control-Max-Age", "600")) } else { r };
            let _ = req.respond(r);
            return;
        }
        let ok = req.headers().iter().any(|h| h.field.equiv("x-wipe-key") && h.value.as_str() == key);
        let gzip = req.headers().iter().any(|h| h.field.equiv("accept-encoding") && h.value.as_str().contains("gzip"));
        if !ok || req.method() != &tiny_http::Method::Post {
            let _ = req.respond(with_cors(Response::from_data(b"forbidden".to_vec()).with_status_code(403)));
            return;
        }
        let mut body = String::new();
        let _ = req.as_reader().take(1024 * 1024).read_to_string(&mut body);
        let parsed = serde_json::from_str::<Value>(&body).map_err(|e| e.to_string());
        // a Evolução: centenas de MB de JSON; vai comprimida e guardada até o histórico mudar
        if gzip && parsed.as_ref().is_ok_and(|v| v.get("cmd").and_then(Value::as_str) == Some("history_trends")) {
            let _ = match trends_gz(app) {
                Ok(gz) => req.respond(with_cors(bytes_response(gz.to_vec(), "application/json", 200, false).with_header(header("Content-Encoding", "gzip")))),
                Err(e) => req.respond(with_cors(bytes_response(Value::String(e).to_string().into_bytes(), "application/json", 400, false))),
            };
            return;
        }
        let (status, text) = match parsed.and_then(|v| invoke(app, &v)) {
            Ok(v) => (200, v.to_string()),
            Err(e) => (400, Value::String(e).to_string()),
        };
        let _ = req.respond(with_cors(bytes_response(text.into_bytes(), "application/json", status, gzip)));
        return;
    }
    let full = req.url().to_string();
    let _ = match asset(app, &full) {
        Some((bytes, mime)) => req.respond(bytes_response(bytes, &mime, 200, false)),
        None => req.respond(Response::from_string("not found").with_status_code(404)),
    };
}

/// A Evolução comprimida, guardada pela lista de noites (id + quando cada uma foi salva).
fn trends_gz(app: &AppHandle) -> Result<Arc<Vec<u8>>, String> {
    static CACHE: Mutex<Option<(String, Arc<Vec<u8>>)>> = Mutex::new(None);
    // um visitante por vez monta a resposta; os outros esperam e levam a pronta
    static BUILDING: Mutex<()> = Mutex::new(());
    let _one = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
    let key: String = history::history_list(app.clone())?.iter().map(|e| format!("{}:{};", e.id, e.saved_at)).collect();
    if let Some((k, gz)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if *k == key {
            return Ok(gz.clone());
        }
    }
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    let json = history::trends_json(app)?;
    // nível padrão: ~15% menor que o rápido; o custo fica só na primeira montagem (vai para o cache)
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    let gz = Arc::new(enc.finish().map_err(|e| e.to_string())?);
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((key, gz.clone()));
    Ok(gz)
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
}

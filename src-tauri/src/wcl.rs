//! API v2 do Warcraft Logs (GraphQL), para comparar com os top players da spec.
//!
//! O usuário cria um client em warcraftlogs.com/api/clients e cola o client ID e o secret no
//! app; os dois ficam no cofre de credenciais do sistema. O token (client credentials) fica só
//! na memória. As consultas são montadas na UI; aqui só se envia, e as respostas de dados que
//! não mudam (fights de reports já enviados) ficam em cache no disco para poupar os pontos
//! da API.

use base64::Engine;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use wipe_core::i18n::pick;

const KEYRING_SERVICE: &str = "wipe-cause";
const TOKEN_URL: &str = "https://www.warcraftlogs.com/oauth/token";
const API_URL: &str = "https://www.warcraftlogs.com/api/v2/client";

static TOKEN: Mutex<Option<(String, Instant)>> = Mutex::new(None);

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, name).map_err(|e| e.to_string())
}

pub(crate) fn credentials() -> Option<(String, String)> {
    let id = entry("wcl-client-id").ok()?.get_password().ok().filter(|v| !v.is_empty())?;
    let secret = entry("wcl-client-secret").ok()?.get_password().ok().filter(|v| !v.is_empty())?;
    Some((id, secret))
}

/// Consultas ao mesmo tempo, somando tudo o que o app pede (importação, replay, telas).
const MAX_QUERIES: u64 = crate::wcl_pool::WORKERS as u64;

/// Fila por ordem de chegada: no máximo `MAX_QUERIES` passam de cada vez.
pub(crate) struct Queue {
    /// (senhas dadas, consultas terminadas)
    count: Mutex<(u64, u64)>,
    freed: Condvar,
}

pub(crate) struct Turn<'a>(&'a Queue);

impl Queue {
    const fn new() -> Self {
        Queue { count: Mutex::new((0, 0)), freed: Condvar::new() }
    }
    fn turn(&self) -> Turn<'_> {
        let mut c = self.count.lock().unwrap_or_else(|e| e.into_inner());
        let ticket = c.0;
        c.0 += 1;
        while ticket >= c.1 + MAX_QUERIES {
            c = self.freed.wait(c).unwrap_or_else(|e| e.into_inner());
        }
        Turn(self)
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.count.lock().unwrap_or_else(|e| e.into_inner()).1 += 1;
        self.0.freed.notify_all();
    }
}

static QUERIES: Queue = Queue::new();

/// Espera a vez de consultar a API; a vez acaba quando o valor sai de escopo.
pub(crate) fn turn() -> Turn<'static> {
    QUERIES.turn()
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).build()
}

/// Conexões que acabaram de responder: a próxima consulta usa uma delas, sem outro aperto de mão TLS.
/// Uma por agente (o ureq guarda uma por servidor).
static WARM: Mutex<Vec<(ureq::Agent, Instant)>> = Mutex::new(Vec::new());
/// Parada há mais que isso, ela pode ter caído sem aviso (roteador, PC suspenso).
const WARM_FOR: Duration = Duration::from_secs(20);

fn warm() -> std::sync::MutexGuard<'static, Vec<(ureq::Agent, Instant)>> {
    WARM.lock().unwrap_or_else(|e| e.into_inner())
}

/// Um agente com a conexão aberta, se houver. O ureq vê antes de usar se o servidor já a fechou, e aí
/// abre outra; nenhuma consulta é mandada de novo.
fn warm_agent() -> Option<ureq::Agent> {
    let mut w = warm();
    w.retain(|(_, since)| since.elapsed() < WARM_FOR);
    w.pop().map(|(a, _)| a)
}

/// O corpo de uma consulta, que anota se o ureq já o pegou para mandar (ele vai depois dos cabeçalhos).
struct Body<'a> {
    rest: &'a [u8],
    taken: &'a std::cell::Cell<bool>,
}

impl std::io::Read for Body<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.taken.set(true);
        self.rest.read(buf)
    }
}

fn http_error(code: u16, body: String) -> String {
    match code {
        400 | 401 | 403 => pick("O Warcraft Logs recusou o client ID/secret. Confira os dois em warcraftlogs.com/api/clients.", "Warcraft Logs rejected the client ID/secret. Check both at warcraftlogs.com/api/clients."),
        429 => pick("Limite de pontos da API do Warcraft Logs atingido nesta hora. Tente de novo mais tarde.", "Warcraft Logs API point limit reached for this hour. Try again later."),
        _ => {
            let body: String = body.chars().take(300).collect();
            pick(format!("O Warcraft Logs respondeu {code}: {body}"), format!("Warcraft Logs answered {code}: {body}"))
        }
    }
}

/// Token de acesso (client credentials), renovado um pouco antes de expirar.
fn token(id: &str, secret: &str) -> Result<String, String> {
    if let Some((t, until)) = TOKEN.lock().unwrap().as_ref() {
        if Instant::now() < *until {
            return Ok(t.clone());
        }
    }
    let basic = base64::engine::general_purpose::STANDARD.encode(format!("{id}:{secret}"));
    let res = agent()
        .post(TOKEN_URL)
        .set("Authorization", &format!("Basic {basic}"))
        .send_form(&[("grant_type", "client_credentials")]);
    let json: serde_json::Value = match res {
        Ok(r) => r.into_json().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(code, r)) => return Err(http_error(code, r.into_string().unwrap_or_default())),
        Err(e) => return Err(pick(format!("Sem conexão com o Warcraft Logs: {e}"), format!("No connection to Warcraft Logs: {e}"))),
    };
    let t = json["access_token"].as_str().ok_or_else(|| pick("Resposta de token inválida do Warcraft Logs.", "Invalid token response from Warcraft Logs."))?.to_string();
    let secs = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(300).max(60);
    *TOKEN.lock().unwrap() = Some((t.clone(), Instant::now() + Duration::from_secs(secs)));
    Ok(t)
}

/// Erro 401: o token não vale mais.
/// Sessão expirada: marcador interno (refaz o token e tenta de novo); vira mensagem no idioma atual se sobrar.
pub(crate) const UNAUTHORIZED: &str = "wcl-unauthorized";

fn unauthorized_message() -> String {
    pick("Sessão do Warcraft Logs expirou; tente de novo.", "The Warcraft Logs session expired; try again.")
}

/// O mesmo que `Response::into_json`, que lê a resposta descompactada de byte em byte.
fn read_json(r: ureq::Response) -> Result<serde_json::Value, String> {
    serde_json::from_reader(std::io::BufReader::with_capacity(1 << 16, r.into_reader())).map_err(|e| match e.io_error_kind() {
        Some(std::io::ErrorKind::TimedOut) => e.to_string(),
        _ => format!("Failed to read JSON: {e}"), // i18n-ignore: o texto do ureq
    })
}

/// POST de uma consulta GraphQL com um token (do client ou do usuário).
pub(crate) fn post_graphql(url: &str, token: &str, query: &str, variables: &serde_json::Value) -> Result<serde_json::Value, String> {
    let body = serde_json::json!({ "query": query, "variables": variables }).to_string();
    let taken = std::cell::Cell::new(false);
    let request = |a: &ureq::Agent| {
        a.post(url)
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "application/json")
            .set("Content-Length", &body.len().to_string())
    };
    let payload = || Body { rest: body.as_bytes(), taken: &taken };
    let open = warm_agent();
    let reused = open.is_some();
    let mut a = open.unwrap_or_else(agent);
    let mut res = request(&a).send(payload());
    // a conexão parada foi derrubada (RST) e o ureq desiste ao conferi-la. Só se nada da consulta saiu, ela
    // vai por uma conexão nova
    if reused && !taken.get() && matches!(&res, Err(ureq::Error::Transport(t)) if t.kind() == ureq::ErrorKind::Io) {
        a = agent();
        res = request(&a).send(payload());
    }
    let mut json: serde_json::Value = match res {
        Ok(r) => read_json(r)?,
        Err(ureq::Error::Status(401, _)) => return Err(UNAUTHORIZED.into()),
        Err(ureq::Error::Status(code, r)) => return Err(http_error(code, r.into_string().unwrap_or_default())),
        Err(e) => return Err(pick(format!("Sem conexão com o Warcraft Logs: {e}"), format!("No connection to Warcraft Logs: {e}"))),
    };
    warm().push((a, Instant::now()));
    if let Some(errs) = json["errors"].as_array().filter(|e| !e.is_empty()) {
        let msg: Vec<&str> = errs.iter().filter_map(|e| e["message"].as_str()).collect();
        let m = msg.join("; ");
        return Err(pick(format!("Erro na consulta ao Warcraft Logs: {m}"), format!("Warcraft Logs query error: {m}")));
    }
    Ok(json["data"].take())
}

pub(crate) fn graphql(id: &str, secret: &str, query: &str, variables: &serde_json::Value) -> Result<serde_json::Value, String> {
    let res = post_graphql(API_URL, &token(id, secret)?, query, variables);
    if res.as_ref().is_err_and(|e| e == UNAUTHORIZED) {
        *TOKEN.lock().unwrap() = None; // token revogado: tenta de novo na próxima
        return Err(unauthorized_message());
    }
    res
}

/// Consulta com o login do usuário (vê os reports não listados e privados das guildas dele);
/// sem login, com o client cadastrado (só reports públicos).
pub(crate) fn api_query(query: &str, variables: &serde_json::Value) -> Result<serde_json::Value, String> {
    // a vez vem antes do token: na fila ele poderia vencer
    let _turn = turn();
    if let Some(t) = crate::wcl_auth::user_token() {
        let res = post_graphql(crate::wcl_auth::USER_API, &t, query, variables);
        if res.as_ref().is_err_and(|e| e == UNAUTHORIZED) {
            crate::wcl_auth::forget_session();
            return Err(pick("O login do Warcraft Logs expirou. Entre de novo em Configurações → Warcraft Logs.", "The Warcraft Logs login expired. Sign in again in Settings → Warcraft Logs."));
        }
        return res;
    }
    let (id, secret) = credentials().ok_or_else(|| pick("Entre com sua conta do Warcraft Logs (Configurações → Warcraft Logs).", "Sign in with your Warcraft Logs account (Settings → Warcraft Logs)."))?;
    graphql(&id, &secret, query, variables)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WclConfig {
    /// dá para consultar a API (login do usuário ou client cadastrado)
    pub configured: bool,
    /// quem entrou com a conta do Warcraft Logs
    pub user: Option<crate::wcl_auth::WclUser>,
    /// o login com a conta está disponível nesta versão
    pub login_available: bool,
    /// para mostrar qual client está salvo (o secret nunca volta para a UI)
    pub client_id: Option<String>,
}

#[tauri::command]
pub fn wcl_get_config() -> WclConfig {
    let id = entry("wcl-client-id").ok().and_then(|e| e.get_password().ok()).filter(|v| !v.is_empty());
    let user = crate::wcl_auth::saved_user();
    WclConfig { configured: user.is_some() || credentials().is_some(), user, login_available: crate::wcl_auth::client_id().is_some(), client_id: id }
}

/// Valida (pedindo um token) e guarda. Strings vazias apagam.
#[tauri::command]
pub async fn wcl_set_config(client_id: String, client_secret: String) -> Result<(), String> {
    let (id, secret) = (client_id.trim().to_string(), client_secret.trim().to_string());
    *TOKEN.lock().unwrap() = None;
    if id.is_empty() && secret.is_empty() {
        let _ = entry("wcl-client-id")?.delete_credential();
        let _ = entry("wcl-client-secret")?.delete_credential();
        return Ok(());
    }
    if id.is_empty() || secret.is_empty() {
        return Err(pick("Preencha o client ID e o client secret.", "Fill in the client ID and the client secret."));
    }
    let (i, s) = (id.clone(), secret.clone());
    tauri::async_runtime::spawn_blocking(move || token(&i, &s)).await.map_err(|e| e.to_string())??;
    entry("wcl-client-id")?.set_password(&id).map_err(|e| pick(format!("não foi possível guardar: {e}"), format!("could not store: {e}")))?;
    entry("wcl-client-secret")?.set_password(&secret).map_err(|e| pick(format!("não foi possível guardar: {e}"), format!("could not store: {e}")))?;
    Ok(())
}

/// Nome de arquivo seguro para a chave de cache vinda da UI.
fn cache_file(app: &AppHandle, key: &str) -> Option<PathBuf> {
    let safe: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(120).collect();
    (!safe.is_empty()).then(|| Some(app.path().app_data_dir().ok()?.join("wcl-cache").join(format!("{safe}.json"))))?
}

/// Consulta GraphQL. `cache_key`: guarda a resposta no disco (só para dados que não mudam).
#[tauri::command]
pub async fn wcl_query(app: AppHandle, query: String, variables: serde_json::Value, cache_key: Option<String>) -> Result<serde_json::Value, String> {
    let file = cache_key.as_deref().and_then(|k| cache_file(&app, k));
    if let Some(f) = &file {
        if let Some(v) = std::fs::read_to_string(f).ok().and_then(|s| serde_json::from_str(&s).ok()) {
            return Ok(v);
        }
    }
    let data = tauri::async_runtime::spawn_blocking(move || api_query(&query, &variables)).await.map_err(|e| e.to_string())??;
    if let Some(f) = &file {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(f, data.to_string());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_more_than_the_limit_and_first_come_first_served() {
        use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
        let (queue, flying, most, order) = (Queue::new(), AtomicU64::new(0), AtomicU64::new(0), Mutex::new(Vec::new()));
        std::thread::scope(|s| {
            let hold: Vec<Turn> = (0..MAX_QUERIES).map(|_| queue.turn()).collect();
            for i in 0..12 {
                let (queue, flying, most, order) = (&queue, &flying, &most, &order);
                s.spawn(move || {
                    let _turn = queue.turn();
                    most.fetch_max(flying.fetch_add(1, SeqCst) + 1, SeqCst);
                    order.lock().unwrap().push(i);
                    std::thread::sleep(Duration::from_millis(5));
                    flying.fetch_sub(1, SeqCst);
                });
                // cada um entra na fila antes do próximo
                while queue.count.lock().unwrap().0 < MAX_QUERIES + i + 1 {
                    std::thread::yield_now();
                }
            }
            drop(hold);
        });
        assert_eq!(most.load(SeqCst), MAX_QUERIES);
        // de quatro em quatro; dentro do grupo, as threads acordam em qualquer ordem
        let order = order.into_inner().unwrap();
        assert!(order.iter().enumerate().all(|(at, i)| (at as u64).abs_diff(*i) < MAX_QUERIES), "{order:?}");
    }

    #[test]
    fn friendly_errors() {
        wipe_core::i18n::set_english(false); // as mensagens conferidas são as em português
        assert!(http_error(401, String::new()).contains("client ID"));
        assert!(http_error(429, String::new()).contains("Limite"));
        assert!(http_error(500, "x".repeat(1000)).len() < 400);
    }

    /// Servidor local: responde uma consulta por conexão e a derruba (RST: fecha com um byte por ler).
    #[test]
    fn a_connection_reset_while_idle_is_replaced_and_no_query_goes_out_twice() {
        use std::io::{Read, Write};
        let _one = WARM_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/api", server.local_addr().unwrap());
        let (tx, asked) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for mut stream in server.incoming().flatten() {
                let (mut got, mut byte) = (Vec::new(), [0]);
                // a consulta termina em `"variables":{"n":1}}`: a última chave fica por ler
                while !got.ends_with(b"}") && stream.read(&mut byte).unwrap_or(0) == 1 {
                    got.push(byte[0]);
                }
                let _ = tx.send(got.iter().rev().nth(1).copied());
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 17\r\n\r\n{\"data\":{\"ok\":1}}");
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        for n in 1..=4 {
            assert_eq!(post_graphql(&url, "t", "query", &serde_json::json!({ "n": n })).unwrap(), serde_json::json!({ "ok": 1 }));
            std::thread::sleep(Duration::from_millis(150));
        }
        assert_eq!(asked.try_iter().collect::<Vec<_>>(), [Some(b'1'), Some(b'2'), Some(b'3'), Some(b'4')], "cada consulta uma vez");
    }

    /// `WARM` é de todos: um teste de conexões de cada vez.
    static WARM_TESTS: Mutex<()> = Mutex::new(());

    /// Servidor local: conta as conexões e fecha a primeira depois de duas respostas.
    #[test]
    fn reuses_the_connection_and_opens_another_when_it_was_closed() {
        use std::io::{BufRead, BufReader, Read, Write};
        let _one = WARM_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/api", server.local_addr().unwrap());
        let (tx, connections) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for (n, stream) in server.incoming().flatten().enumerate() {
                let mut reader = BufReader::new(stream);
                for request in 0.. {
                    let (mut line, mut length) = (String::new(), 0);
                    while reader.read_line(&mut line).unwrap_or(0) > 0 && line != "\r\n" {
                        if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
                            length = v.trim().parse().unwrap();
                        }
                        line.clear();
                    }
                    let mut body = vec![0; length];
                    if length == 0 || reader.read_exact(&mut body).is_err() {
                        break;
                    }
                    let _ = tx.send((n, request));
                    let text = r#"{"data":{"ok":1}}"#;
                    let _ = write!(reader.get_mut(), "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{text}", text.len());
                    if n == 0 && request == 1 {
                        break;
                    }
                }
            }
        });
        for _ in 0..4 {
            assert_eq!(post_graphql(&url, "t", "query", &serde_json::json!({})).unwrap(), serde_json::json!({ "ok": 1 }));
            std::thread::sleep(Duration::from_millis(100));
        }
        let asked: Vec<(usize, usize)> = connections.try_iter().collect();
        assert_eq!(asked, [(0, 0), (0, 1), (1, 0), (1, 1)], "nenhuma consulta repetida");
    }
}

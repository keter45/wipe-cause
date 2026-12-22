//! Resumo dos pulls no Discord por webhook (o líder cola a URL do webhook do canal da raid).
//! A mensagem é montada na UI (mesma lógica do veredito do pull); aqui só se envia.

use crate::settings;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use wipe_core::i18n::pick;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordConfig {
    pub webhook: Option<String>,
    /// postar automaticamente no modo ao vivo (como imagem): o pull do wipe, o resumo do boss
    /// no kill e o resumo da noite no fim da raid
    pub on_wipe: bool,
    pub on_kill: bool,
    #[serde(default = "settings::yes")]
    pub on_night: bool,
    /// chave geral do envio automático; desligada, os de cima ficam guardados mas nada vai
    #[serde(default = "settings::yes")]
    pub auto: bool,
    /// junto com o cartão do wipe, o clipe (WebP animado) dos segundos do erro
    #[serde(default = "settings::yes")]
    pub clip: bool,
}

/// Começos aceitos de webhook (os mesmos de WEBHOOK_PREFIXES em src/web/integrations.ts).
const WEBHOOK_PREFIXES: [&str; 4] = ["https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/", "https://ptb.discord.com/api/webhooks/", "https://canary.discord.com/api/webhooks/"];

/// Aceita só webhooks do Discord (a URL vai direto para uma requisição HTTP).
pub fn valid_webhook(url: &str) -> bool {
    WEBHOOK_PREFIXES.iter().any(|p| url.starts_with(p))
}

#[tauri::command]
pub fn discord_get_config(app: AppHandle) -> DiscordConfig {
    let s = settings::load(&app);
    DiscordConfig { webhook: s.discord_webhook, on_wipe: s.discord_on_wipe, on_kill: s.discord_on_kill, on_night: s.discord_on_night, auto: s.discord_auto, clip: s.discord_clip }
}

#[tauri::command]
pub fn discord_set_config(app: AppHandle, config: DiscordConfig) -> Result<(), String> {
    let webhook = settings::clean_dir(config.webhook);
    if let Some(w) = &webhook {
        if !valid_webhook(w) {
            return Err(pick("Isso não parece um webhook do Discord (https://discord.com/api/webhooks/…).", "That doesn't look like a Discord webhook (https://discord.com/api/webhooks/…)."));
        }
    }
    settings::update(&app, |s| {
        s.discord_webhook = webhook;
        s.discord_on_wipe = config.on_wipe;
        s.discord_on_kill = config.on_kill;
        s.discord_on_night = config.on_night;
        s.discord_auto = config.auto;
        s.discord_clip = config.clip;
    })
}

/// O webhook do envio: `webhook` = outro destino (ex.: testar antes de salvar); sem ele, o salvo.
fn resolve_webhook(app: &AppHandle, webhook: Option<String>) -> Result<String, String> {
    let url = webhook
        .or_else(|| settings::load(app).discord_webhook)
        .ok_or_else(|| pick("Nenhum webhook do Discord configurado.", "No Discord webhook set up."))?;
    if !valid_webhook(&url) {
        return Err(pick("Webhook do Discord inválido.", "Invalid Discord webhook."));
    }
    Ok(url)
}

/// O mesmo texto de erro para mensagem e arquivos (e o mesmo do site, em src/web/integrations.ts).
fn send_error(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(404, _) => pick("O Discord não achou esse webhook (foi apagado?).", "Discord couldn't find that webhook (was it deleted?)."),
        ureq::Error::Status(429, _) => pick("O Discord limitou os envios; tente de novo em alguns segundos.", "Discord is rate limiting; try again in a few seconds."),
        ureq::Error::Status(413, _) => pick("Imagem grande demais para o Discord.", "Image too large for Discord."),
        ureq::Error::Status(code, r) => {
            let body: String = r.into_string().unwrap_or_default().chars().take(300).collect();
            pick(format!("O Discord recusou a mensagem ({code}): {body}"), format!("Discord rejected the message ({code}): {body}"))
        }
        e => pick(format!("Sem conexão com o Discord: {e}"), format!("No connection to Discord: {e}")),
    }
}

/// O último canal lido, com o webhook de que ele veio: só pergunta de novo se o webhook mudar.
static CHANNEL: Mutex<Option<(String, String)>> = Mutex::new(None);

/// 16 hex do SHA-256 do `channel_id`: o servidor da guilda compara canais sem saber qual é.
fn channel_hash(channel_id: &str) -> String {
    Sha256::digest(channel_id.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// O canal do webhook salvo, como hash (docs/designs/raid-turn.md): dois webhooks do mesmo canal contam
/// como um. O `GET` do webhook não pede login, e o endereço dele não sai deste PC.
#[tauri::command]
pub async fn discord_channel(app: AppHandle) -> Result<String, String> {
    let url = resolve_webhook(&app, None)?;
    if let Some((from, hash)) = CHANNEL.lock().map_err(|e| e.to_string())?.as_ref() {
        if *from == url {
            return Ok(hash.clone());
        }
    }
    let hash = tauri::async_runtime::spawn_blocking({
        let url = url.clone();
        move || {
            let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(5)).build();
            let v: serde_json::Value = agent.get(&url).call().map_err(send_error)?.into_json().map_err(|e| e.to_string())?;
            v["channel_id"].as_str().map(channel_hash).ok_or_else(|| pick("O Discord não disse qual é o canal do webhook.", "Discord didn't say which channel the webhook is for."))
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    *CHANNEL.lock().map_err(|e| e.to_string())? = Some((url, hash.clone()));
    Ok(hash)
}

/// Envia a mensagem (JSON do webhook: content/embeds).
#[tauri::command]
pub async fn discord_post(app: AppHandle, mut payload: serde_json::Value, webhook: Option<String>) -> Result<(), String> {
    with_share_link(&mut payload);
    let url = resolve_webhook(&app, webhook)?;
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).build();
        agent.post(&url).send_json(payload).map(|_| ()).map_err(send_error)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Um arquivo para o Discord: nome, tipo (image/png, image/webp) e o conteúdo em base64.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordFile {
    pub name: String,
    pub mime: String,
    pub data_b64: String,
}

/// Envia a mensagem com arquivos (o cartão e, no wipe, o clipe do erro); o embed pode usar
/// `attachment://<nome>`.
#[tauri::command]
pub async fn discord_post_files(app: AppHandle, mut payload: serde_json::Value, files: Vec<DiscordFile>, webhook: Option<String>) -> Result<(), String> {
    with_share_link(&mut payload);
    let url = resolve_webhook(&app, webhook)?;
    if !files.iter().all(|f| ALLOWED_MIME.contains(&f.mime.as_str())) {
        return Err("file type not allowed".into());
    }
    let mut decoded = Vec::with_capacity(files.len());
    for f in files {
        let data = base64::engine::general_purpose::STANDARD.decode(f.data_b64).map_err(|e| e.to_string())?;
        decoded.push((f.name, f.mime, data));
    }
    post_multipart(url, &payload, decoded).await
}

/// Link de visualização ligado: vai junto em toda mensagem (o fixo, se houver; senão o do túnel).
fn with_share_link(payload: &mut serde_json::Value) {
    if let Some(link) = crate::share::public_link() {
        append_link(payload, &link);
    }
}

/// Põe o link no fim do texto da mensagem, sem passar dos 2000 caracteres do Discord. Entre `< >`
/// para o Discord não abrir uma prévia grande do site.
fn append_link(payload: &mut serde_json::Value, link: &str) {
    let Some(obj) = payload.as_object_mut() else { return };
    let line = pick(format!("👁️ Ver ao vivo: <{link}>"), format!("👁️ Watch live: <{link}>"));
    let current = obj.get("content").and_then(|c| c.as_str()).unwrap_or("").trim_end().to_string();
    if current.contains(link) {
        return;
    }
    let room = 2000usize.saturating_sub(line.chars().count() + 1);
    let content = if current.is_empty() {
        line
    } else {
        let kept: String = current.chars().take(room).collect();
        format!("{kept}\n{line}")
    };
    obj.insert("content".into(), serde_json::Value::String(content));
}

/// Tipos de arquivo que vão ao Discord (os mesmos de ALLOWED_MIME em src/web/integrations.ts).
const ALLOWED_MIME: [&str; 2] = ["image/png", "image/webp"];

async fn post_multipart(url: String, payload: &serde_json::Value, files: Vec<(String, String, Vec<u8>)>) -> Result<(), String> {
    let (content_type, body) = multipart(&payload.to_string(), &files);
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).build();
        agent.post(&url).set("Content-Type", &content_type).send_bytes(&body).map(|_| ()).map_err(send_error)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// multipart/form-data com `payload_json` e `files[0]` (formato do webhook do Discord).
fn multipart(payload_json: &str, files: &[(String, String, Vec<u8>)]) -> (String, Vec<u8>) {
    let boundary = "----wipecause7f3a9c2e";
    let mut body = Vec::with_capacity(files.iter().map(|f| f.2.len()).sum::<usize>() + payload_json.len() + 512);
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n{payload_json}\r\n").as_bytes(),
    );
    for (i, (name, mime, data)) in files.iter().enumerate() {
        let safe_name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"files[{i}]\"; filename=\"{safe_name}\"\r\nContent-Type: {mime}\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_discord_webhooks() {
        assert!(valid_webhook("https://discord.com/api/webhooks/123/abc"));
        assert!(valid_webhook("https://discordapp.com/api/webhooks/123/abc"));
        assert!(!valid_webhook("https://example.com/api/webhooks/123/abc"));
        assert!(!valid_webhook("http://discord.com/api/webhooks/123/abc"));
    }

    #[test]
    fn channel_hash_is_short_and_stable() {
        let h = channel_hash("123456789012345678");
        assert_eq!(h.len(), 16);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(h, channel_hash("123456789012345678"));
        assert_ne!(h, channel_hash("123456789012345679"));
    }

    #[test]
    fn share_link_goes_at_the_end_of_the_text() {
        let mut p = serde_json::json!({ "content": "Wipe 3", "embeds": [] });
        append_link(&mut p, "https://site/?v=abc");
        let c = p["content"].as_str().unwrap();
        assert!(c.starts_with("Wipe 3\n") && c.ends_with("<https://site/?v=abc>"), "{c}");
        // sem texto: o link vira o texto; de novo: não duplica
        let mut q = serde_json::json!({ "embeds": [] });
        append_link(&mut q, "https://site/?v=abc");
        append_link(&mut q, "https://site/?v=abc");
        assert_eq!(q["content"].as_str().unwrap().matches("https://site").count(), 1);
        // texto no limite: corta o texto, o link fica inteiro
        let mut r = serde_json::json!({ "content": "x".repeat(2000) });
        append_link(&mut r, "https://site/?v=abc");
        let c = r["content"].as_str().unwrap();
        assert!(c.chars().count() <= 2000 && c.ends_with("<https://site/?v=abc>"));
    }

    #[test]
    fn multipart_has_payload_and_file() {
        let files = vec![("pull 12.png".to_string(), "image/png".to_string(), b"PNGDATA".to_vec()), ("erro.webp".to_string(), "image/webp".to_string(), b"WEBPDATA".to_vec())];
        let (ct, body) = multipart(r#"{"content":"oi"}"#, &files);
        let text = String::from_utf8_lossy(&body);
        let boundary = ct.split("boundary=").nth(1).unwrap();
        assert!(text.starts_with(&format!("--{boundary}")));
        assert!(text.contains("name=\"payload_json\"") && text.contains(r#"{"content":"oi"}"#));
        assert!(text.contains("filename=\"pull12.png\"") && text.contains("PNGDATA"));
        assert!(text.ends_with(&format!("\r\n--{boundary}--\r\n")));
        // o Discord exige CRLF entre cabeçalhos e corpo de cada parte
        assert!(text.contains("Content-Type: image/png\r\n\r\nPNGDATA\r\n"));
        assert!(!text.replace("\r\n", "").contains('\n'));
        // o segundo arquivo (o clipe) vai como files[1], com o tipo dele
        assert!(text.contains("name=\"files[1]\"; filename=\"erro.webp\"\r\nContent-Type: image/webp\r\n\r\nWEBPDATA\r\n"));
    }
}

// Análises da guilda no site (docs/designs/guild-share.md). A publicação é o mesmo código do site
// (src/lib/guild.ts), rodando na janela do app; só a sessão passa por aqui, porque o token do
// Warcraft Logs fica no cofre do sistema e não sai para a interface. O token vai uma vez para o
// site, que confere a guilda no WCL e devolve a sessão dele (o token não fica guardado lá).

use serde_json::{json, Value};
use std::time::Duration;
use wipe_core::i18n::pick;

use crate::wcl_auth;

/// O site das guildas. No desenvolvimento, `WIPE_GUILD_SITE` troca (ex.: `wrangler pages dev`).
const SITE: &str = "https://wipe-cause.pages.dev";

/// Para onde o token pode ir: só o site (ou o de desenvolvimento), nunca um endereço vindo da tela.
fn allowed_site(site: &str) -> Option<String> {
    let site = site.trim_end_matches('/');
    let dev = cfg!(debug_assertions).then(|| std::env::var("WIPE_GUILD_SITE").ok()).flatten();
    [Some(SITE.to_string()), dev].into_iter().flatten().map(|s| s.trim_end_matches('/').to_string()).find(|s| s == site)
}

/// Abre a sessão do site com o login do WCL deste PC. Devolve o que o `POST /api/session` devolve.
#[tauri::command]
pub async fn guild_session(site: String) -> Result<Value, String> {
    let Some(site) = allowed_site(&site) else {
        return Err(pick(format!("endereço do site não permitido: {site}"), format!("site address not allowed: {site}")));
    };
    tauri::async_runtime::spawn_blocking(move || {
        let token = wcl_auth::user_token().ok_or_else(|| {
            pick(
                "Entre no Warcraft Logs (Configurações → Warcraft Logs) para publicar: é pelo login que o site sabe a sua guilda.",
                "Sign in to Warcraft Logs (Settings → Warcraft Logs) to publish: the sign-in is how the site knows your guild.",
            )
        })?;
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(30)).build();
        match agent.post(&format!("{site}/api/session")).send_json(json!({ "token": token })) {
            Ok(r) => r.into_json::<Value>().map_err(|e| e.to_string()),
            Err(ureq::Error::Status(401, _)) => Err(pick("o Warcraft Logs recusou o login: entre de novo nas Configurações", "Warcraft Logs rejected the sign-in: sign in again in Settings")),
            Err(ureq::Error::Status(code, r)) => {
                let body = r.into_string().unwrap_or_default();
                Err(pick(format!("o site respondeu {code}: {body}"), format!("the site answered {code}: {body}")))
            }
            Err(e) => Err(pick(format!("sem conexão com o site: {e}"), format!("no connection to the site: {e}"))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_only_goes_to_the_site() {
        assert_eq!(allowed_site("https://wipe-cause.pages.dev/").as_deref(), Some(SITE));
        assert_eq!(allowed_site("https://evil.example"), None);
        assert_eq!(allowed_site("https://wipe-cause.pages.dev.evil.example"), None);
    }
}

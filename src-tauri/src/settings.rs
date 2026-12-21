//! Configuração do app que varia de PC para PC (pastas cadastradas pelo usuário), em
//! settings.json na pasta de configuração do app.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use crate::store::{self, Loaded};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize)]
pub struct Settings {
    /// vídeos do Warcraft Recorder
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wcr_dir: Option<String>,
    /// pasta Logs do WoW (onde ficam os WoWCombatLog*.txt)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logs_dir: Option<String>,
    /// webhook do Discord para o resumo dos pulls (modo ao vivo)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discord_webhook: Option<String>,
    #[serde(default = "yes")]
    pub discord_on_wipe: bool,
    #[serde(default = "yes")]
    pub discord_on_kill: bool,
    /// resumo da noite no fim da raid (ao vivo)
    #[serde(default = "yes")]
    pub discord_on_night: bool,
    /// chave geral do envio automático (botão no topo): desligada, nada vai sozinho ao Discord
    #[serde(default = "yes")]
    pub discord_auto: bool,
    /// junto com o cartão do wipe, o clipe (WebP animado) dos segundos do erro que acabou com a try
    #[serde(default = "yes")]
    pub discord_clip: bool,
    /// "Pergunte à IA": provedor, URL (compatível com OpenAI) e modelo; a chave fica no cofre do sistema
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_model: Option<String>,
    /// nuvem do Warcraft Recorder: conta e guilda (a senha fica no cofre)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wcr_cloud_user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wcr_cloud_guild: Option<String>,
    /// abrir o app quando o WoW abrir (ele inicia com o Windows, escondido na bandeja)
    #[serde(default)]
    pub open_with_wow: bool,
    /// idioma do app ("pt" | "en"): mensagens do backend, menu da bandeja e avisos do Windows
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locale: Option<String>,
    /// recursos experimentais (link de visualização): escondidos até destravar em Configurações → Sobre
    #[serde(default)]
    pub experimental: bool,
    /// link de visualização: a chave fica a mesma entre um dia e outro ("Gerar link novo" troca)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_key: Option<String>,
    /// Gist secreto com o endereço atual do túnel (o link fixo é `<site>?v=<id>`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_gist: Option<String>,
    /// conta do GitHub do token (o token fica no cofre)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_github_user: Option<String>,
    /// o link estava ligado: o app liga de novo ao abrir
    #[serde(default)]
    pub share_on: bool,
}

pub(crate) fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Settings { wcr_dir: None, logs_dir: None, discord_webhook: None, discord_on_wipe: true, discord_on_kill: true, discord_on_night: true, discord_auto: true, discord_clip: true, ai_provider: None, ai_base_url: None, ai_model: None, wcr_cloud_user: None, wcr_cloud_guild: None, open_with_wow: false, locale: None, experimental: false, share_key: None, share_gist: None, share_github_user: None, share_on: false }
    }
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    path(app).and_then(|p| read(&p)).unwrap_or_default()
}

/// `Err` = o arquivo existe e não deu para ler agora (não é o mesmo que "sem configuração").
fn read(path: &Path) -> Result<Settings, String> {
    Ok(match store::read_json(path).map_err(|e| e.to_string())? {
        Loaded::Good(s) | Loaded::Restored(s) => s,
        Loaded::Missing | Loaded::Lost => Settings::default(),
    })
}

/// Lê, altera e grava de volta.
pub fn update(app: &AppHandle, change: impl FnOnce(&mut Settings)) -> Result<(), String> {
    update_at(&path(app)?, change)
}

fn update_at(path: &Path, change: impl FnOnce(&mut Settings)) -> Result<(), String> {
    // um por vez do ler ao gravar: duas mudanças juntas (idioma e link, ao abrir) perdiam uma
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = read(path)?;
    change(&mut s);
    let json = serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?;
    store::write_json(path, &json).map_err(|e| e.to_string())
}

/// Caminho digitado/escolhido: sem espaços nas pontas; vazio = sem cadastro.
pub fn clean_dir(dir: Option<String>) -> Option<String> {
    dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cut_file_does_not_reset_the_settings() {
        let dir = store::test_dir("settings");
        let p = dir.join("settings.json");
        update_at(&p, |s| s.logs_dir = Some("D:/Logs".into())).unwrap();
        update_at(&p, |s| s.discord_on_kill = false).unwrap();
        std::fs::write(&p, "{\"logs_dir\": \"D:/L").unwrap();
        // a próxima mudança parte da cópia anterior, não do padrão
        update_at(&p, |s| s.locale = Some("en".into())).unwrap();
        let s = read(&p).unwrap();
        assert_eq!((s.logs_dir.as_deref(), s.locale.as_deref()), (Some("D:/Logs"), Some("en")));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn changes_made_together_are_all_kept() {
        let dir = store::test_dir("settings-race");
        let p = dir.join("settings.json");
        std::thread::scope(|s| {
            s.spawn(|| update_at(&p, |s| s.logs_dir = Some("a".into())).unwrap());
            s.spawn(|| update_at(&p, |s| s.wcr_dir = Some("b".into())).unwrap());
            s.spawn(|| update_at(&p, |s| s.share_key = Some("c".into())).unwrap());
        });
        let s = read(&p).unwrap();
        assert!(s.logs_dir.is_some() && s.wcr_dir.is_some() && s.share_key.is_some());
        std::fs::remove_dir_all(&dir).ok();
    }
}

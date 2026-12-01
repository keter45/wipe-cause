//! Dados públicos de progressão de outras guildas, para o Resumo do tier
//! (docs/designs/tier-review.md): o Raider.IO (colocação, pulls e kills das guildas do realm) e o
//! progstats.io (faixa típica de pulls e de horas de prog de cada boss no mundo).
//!
//! A UI só escolhe a fonte e os parâmetros; a URL é montada aqui, para dois hosts fixos. As
//! respostas ficam em cache no disco por algumas horas (os rankings mudam devagar).

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};
use wipe_core::i18n::pick;

const RIO: &str = "https://raider.io/api/v1";
const PROGSTATS: &str = "https://progstats.io/graphql";
const CACHE_FOR: Duration = Duration::from_secs(6 * 3600);

/// Faixa típica (pulls e tempo de prog) de um boss no mundo, como a página do boss no progstats.io.
const PROGSTATS_QUERY: &str = "query EncounterStats($encounterId: Int!, $difficulty: Int!) { encounterStatSummary: encounterStatSummaryV2(encounterId: $encounterId, difficulty: $difficulty) { killCount pullsRange progTimeRange } }";

/// O pedido, já validado: o caminho no Raider.IO com os parâmetros, ou o boss no progstats.io.
#[derive(Debug, PartialEq)]
enum Request {
    Rio { path: &'static str, query: Vec<(&'static str, String)> },
    Progstats { encounter_id: u64, difficulty: u64 },
}

fn text(params: &serde_json::Value, key: &str) -> Result<String, String> {
    let v = params.get(key).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default();
    // nome de guilda, reino, região e slugs: letras (com acento), números, espaço, ' e -
    let ok = !v.is_empty() && v.chars().count() <= 64 && v.chars().all(|c| c.is_alphanumeric() || " '-_".contains(c));
    ok.then(|| v.to_string()).ok_or_else(|| format!("invalid {key}"))
}

fn number(params: &serde_json::Value, key: &str) -> Result<u64, String> {
    params.get(key).and_then(|v| v.as_u64()).filter(|n| *n < 10_000_000).ok_or_else(|| format!("invalid {key}"))
}

fn request(source: &str, p: &serde_json::Value) -> Result<Request, String> {
    Ok(match source {
        "rio_profile" => Request::Rio {
            path: "/guilds/profile",
            query: vec![("region", text(p, "region")?), ("realm", text(p, "realm")?), ("name", text(p, "name")?), ("fields", "raid_rankings,raid_progression".into())],
        },
        "rio_rankings" => {
            let mut query = vec![("raid", text(p, "raid")?), ("difficulty", text(p, "difficulty")?), ("region", text(p, "region")?), ("page", number(p, "page")?.to_string())];
            // sem realm: a região inteira (ou "world")
            if p.get("realm").is_some_and(|v| !v.is_null()) {
                query.push(("realm", text(p, "realm")?));
            }
            Request::Rio { path: "/raiding/raid-rankings", query }
        }
        "rio_static" => Request::Rio { path: "/raiding/static-data", query: vec![("expansion_id", number(p, "expansionId")?.to_string())] },
        "progstats_encounter" => Request::Progstats { encounter_id: number(p, "encounterId")?, difficulty: number(p, "difficulty")? },
        _ => return Err(format!("unknown source {source}")),
    })
}

fn cache_file(app: &AppHandle, req: &Request) -> Option<PathBuf> {
    let mut h = DefaultHasher::new();
    format!("{req:?}").hash(&mut h);
    Some(app.path().app_data_dir().ok()?.join("ext-cache").join(format!("{:016x}.json", h.finish())))
}

fn fresh(file: &PathBuf) -> bool {
    std::fs::metadata(file).and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age < CACHE_FOR)
}

fn fetch(req: &Request) -> Result<serde_json::Value, String> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(20)).user_agent("wipe-cause").build();
    let res = match req {
        Request::Rio { path, query } => {
            let mut r = agent.get(&format!("{RIO}{path}"));
            for (k, v) in query {
                r = r.query(k, v);
            }
            r.call()
        }
        Request::Progstats { encounter_id, difficulty } => agent
            .post(PROGSTATS)
            .send_json(serde_json::json!({ "query": PROGSTATS_QUERY, "variables": { "encounterId": encounter_id, "difficulty": difficulty } })),
    };
    match res {
        Ok(r) => r.into_json().map_err(|e| e.to_string()),
        // guilda que o Raider.IO não conhece responde 400: a tela mostra "sem dados"
        Err(ureq::Error::Status(400 | 404, _)) => Ok(serde_json::Value::Null),
        Err(ureq::Error::Status(429, _)) => Err(pick("O site pediu para esperar (muitas consultas). Tente de novo em alguns minutos.", "The site asked to wait (too many requests). Try again in a few minutes.")),
        Err(ureq::Error::Status(code, _)) => Err(pick(format!("O site respondeu {code}."), format!("The site answered {code}."))),
        Err(e) => Err(e.to_string()),
    }
}

/// Consulta o Raider.IO ou o progstats.io. `source`: `rio_profile`, `rio_rankings`, `rio_static` ou
/// `progstats_encounter`; null = a fonte não conhece a guilda ou o boss.
#[tauri::command]
pub async fn ext_stats(app: AppHandle, source: String, params: serde_json::Value) -> Result<serde_json::Value, String> {
    let req = request(&source, &params)?;
    let file = cache_file(&app, &req);
    if let Some(f) = file.as_ref().filter(|f| fresh(f)) {
        if let Some(v) = std::fs::read_to_string(f).ok().and_then(|s| serde_json::from_str(&s).ok()) {
            return Ok(v);
        }
    }
    let data = tauri::async_runtime::spawn_blocking(move || fetch(&req)).await.map_err(|e| e.to_string())??;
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
    use serde_json::json;

    #[test]
    fn only_known_sources_and_safe_params() {
        assert!(request("http_get", &json!({ "url": "https://example.com" })).is_err());
        assert!(request("rio_profile", &json!({ "region": "us", "realm": "azralon", "name": "Dynamic&x=1" })).is_err());
        assert!(request("rio_profile", &json!({ "region": "us", "realm": "azralon", "name": "../x" })).is_err());
        assert!(request("rio_rankings", &json!({ "raid": "the-venomous-abyss", "difficulty": "mythic", "region": "us", "realm": "azralon" })).is_err());
        assert!(request("rio_rankings", &json!({ "raid": "the-venomous-abyss", "difficulty": "mythic", "region": "world", "page": 3 })).is_ok());
        assert!(request("rio_rankings", &json!({ "raid": "x", "difficulty": "mythic", "region": "us", "realm": "a&b", "page": 0 })).is_err());
        let ok = request("rio_profile", &json!({ "region": "us", "realm": "azralon", "name": "Clã do Machado" })).unwrap();
        assert!(matches!(ok, Request::Rio { path: "/guilds/profile", .. }));
        assert_eq!(request("progstats_encounter", &json!({ "encounterId": 3492, "difficulty": 5 })).unwrap(), Request::Progstats { encounter_id: 3492, difficulty: 5 });
    }
}

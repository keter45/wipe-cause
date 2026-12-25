//! Warcraft Logs como fonte: os eventos da API v2 (`report.events`) viram os mesmos campos
//! de uma linha do combat log e alimentam o mesmo `PullBuilder` do log local. Assim regras,
//! mortes, notas e mecânicas saem iguais nas duas fontes.
//!
//! Uso: `WclAnalyzer::new` + `add_report` para cada report da noite (fights + masterData),
//! `dedupe` para ficar com uma cópia de cada pull, depois, para cada fight, `begin_fight` →
//! `push_events` (página a página); no fim, `finish`. Nada aqui usa relógio ou disco (roda também no navegador, via wasm).

use crate::analysis::{finalize, FinishedPull, PullBuilder};
use crate::data::GameData;
use crate::local_pulls::LocalPull;
use crate::report::{GearItem, LogReport, Setup, SetupStats, StartAura};
use crate::rules::RuleBook;
use crate::timestamp::format_timestamp;
use serde_json::{Map, Value};
use std::collections::HashMap;

const NIL_GUID: &str = "0000000000000000";
const FLAGS_PLAYER: &str = "0x514";
const FLAGS_PET: &str = "0x1114";
const FLAGS_ENEMY: &str = "0x10a48";
const FLAGS_FRIENDLY_NPC: &str = "0xa18";
const FLAGS_NONE: &str = "0x80000000";

/// Dificuldade do Warcraft Logs -> id de dificuldade do jogo (o que o log local traz).
pub fn game_difficulty(wcl: u32) -> u32 {
    match wcl {
        1 => 17,  // LFR
        3 => 14,  // normal
        4 => 15,  // heroico
        5 => 16,  // mítico
        10 => 8,  // mítica+
        other => other,
    }
}

#[derive(Debug, Clone)]
struct Actor {
    guid: String,
    name: String,
    kind: ActorKind,
    pet_owner: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum ActorKind {
    Player,
    Pet,
    Npc,
}

/// Fight de boss de um dos reports.
#[derive(Debug, Clone)]
pub struct WclFight {
    /// índice do report (ordem do `add_report`)
    pub report: usize,
    pub id: i64,
    pub encounter_id: u32,
    pub name: String,
    /// id do jogo (14/15/16/17, 8 = M+)
    pub difficulty_id: u32,
    pub kill: bool,
    /// ms relativos ao início do report
    pub start_time: i64,
    pub end_time: i64,
    pub size: u32,
    /// início em epoch ms (para casar o mesmo pull entre reports)
    pub abs_start: i64,
}

/// Dois reports do mesmo pull começam com poucos segundos de diferença (relógio de cada PC).
const SAME_PULL_MS: i64 = 20_000;

/// O pull (boss e início em epoch ms) já está entre estes, vindo de outra fonte? A dificuldade
/// não entra: o mesmo pull não tem duas, mas o log e o WCL podem escrever ids diferentes.
pub fn covered_by(pulls: &[crate::Pull], encounter_id: u32, abs_start: i64) -> bool {
    pulls.iter().any(|p| p.encounter_id == encounter_id && (p.start_ms - abs_start).abs() < SAME_PULL_MS)
}

/// Os fights a baixar: os que `covered` não acha nos logs do PC, sem os wipes curtos (a análise
/// descarta: nem baixa).
pub fn missing_fights(fights: &[WclFight], covered: impl Fn(u32, i64) -> bool) -> Vec<WclFight> {
    fights.iter().filter(|f| !is_short_wipe(f) && !covered(f.encounter_id, f.abs_start)).cloned().collect()
}

/// `missing_fights` antes de analisar os logs do PC (`logs`: os pulls de cada um, na ordem em que
/// serão analisados; `night`: de quando a quando um pull conta). `None`: um pull sem fim pode mudar a
/// resposta, e só a análise dos logs diz.
pub fn missing_before_analysis(fights: &[WclFight], logs: &[Vec<LocalPull>], night: (i64, i64)) -> Option<Vec<WclFight>> {
    let near = |pulls: &[LocalPull], encounter_id: u32, at: i64, within: i64| pulls.iter().any(|p| p.encounter_id == encounter_id && (p.start_ms - at).abs() < within);
    // um pull também tira os de logs seguintes perto dele, que tirariam outros: soma as tolerâncias
    let reach = SAME_PULL_MS * (logs.len() as i64 + 1);
    let mut known: Vec<LocalPull> = Vec::new();
    for log in logs {
        let in_night: Vec<LocalPull> = log.iter().filter(|p| p.start_ms >= night.0 && p.start_ms <= night.1).copied().collect();
        let unsure: Vec<LocalPull> = in_night.iter().filter(|p| !p.sure).copied().collect();
        if fights.iter().any(|f| near(&unsure, f.encounter_id, f.abs_start, reach)) {
            return None;
        }
        let fresh: Vec<LocalPull> = in_night.into_iter().filter(|p| p.sure && !near(&known, p.encounter_id, p.start_ms, SAME_PULL_MS)).collect();
        known.extend(fresh);
    }
    Some(missing_fights(fights, |encounter_id, at| near(&known, encounter_id, at, SAME_PULL_MS)))
}

/// Wipe curto (pull falso / reset): a análise descarta, então nem vale baixar.
pub fn is_short_wipe(f: &WclFight) -> bool {
    !f.kill && f.end_time - f.start_time < crate::analysis::MIN_PULL_MS
}

/// Os fights de raid para baixar: sem repetidos (`dedupe`) e sem masmorras. O app e o site usam este.
pub fn raid_fights(fights: &[WclFight]) -> Vec<WclFight> {
    dedupe(fights).into_iter().filter(|f| !crate::data::is_dungeon(f.difficulty_id, f.size)).collect()
}

/// Uma fonte da verdade por pull: o report que cobre mais bosses vale; os outros só entram
/// com os pulls que faltam nele. Devolve os fights escolhidos em ordem de horário.
pub fn dedupe(fights: &[WclFight]) -> Vec<WclFight> {
    let mut coverage: HashMap<usize, usize> = HashMap::new();
    for f in fights {
        *coverage.entry(f.report).or_default() += 1;
    }
    let mut reports: Vec<usize> = coverage.keys().copied().collect();
    reports.sort_by_key(|r| (std::cmp::Reverse(coverage[r]), *r));
    let mut chosen: Vec<WclFight> = Vec::new();
    for r in reports {
        for f in fights.iter().filter(|f| f.report == r) {
            let dup = chosen
                .iter()
                .any(|c| c.encounter_id == f.encounter_id && c.difficulty_id == f.difficulty_id && (c.abs_start - f.abs_start).abs() < SAME_PULL_MS);
            if !dup {
                chosen.push(f.clone());
            }
        }
    }
    chosen.sort_by_key(|f| f.abs_start);
    chosen
}

fn int(v: &Value) -> i64 {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).unwrap_or(0)
}

/// Atores e habilidades de um report (os ids são por report).
struct Source {
    /// código do report (vira o `log_file` dos pulls: `wcl:<código>`, para o replay achar o fight)
    code: String,
    start_time: i64,
    actors: HashMap<i64, Actor>,
    abilities: HashMap<i64, (String, i64)>,
}

/// Analisa um ou mais reports da mesma noite (de pessoas diferentes da raid) como um log só.
pub struct WclAnalyzer {
    sources: Vec<Source>,
    fights: Vec<WclFight>,
    book: RuleBook,
    data: GameData,
    death_cutoff: u32,
    tz_hours: f64,
    finished: Vec<FinishedPull>,
    current: Option<(WclFight, PullBuilder)>,
    events: u64,
    /// wipe: o fight convertido em linhas, para reler cortando na call de wipe (ver `end_fight`)
    redo: Option<Redo>,
    /// `begin_reference`: eventos depois deste tempo do report ficam de fora
    until: Option<i64>,
}

/// O que o fight recebeu, para relê-lo do começo.
#[derive(Default)]
struct Redo {
    /// (t, campos separados por \u{1f})
    lines: Vec<(i64, String)>,
    combatants: Vec<(String, Option<u32>, Setup)>,
}

const REDO_SEP: char = '\u{1f}';

impl WclAnalyzer {
    /// `tz_hours`: fuso de quem vê (o WCL guarda em UTC; o log local vem no fuso do PC).
    pub fn new(book: RuleBook, death_cutoff: u32, tz_hours: f64) -> Self {
        WclAnalyzer {
            sources: Vec::new(),
            fights: Vec::new(),
            book,
            data: GameData::embedded(),
            death_cutoff,
            tz_hours,
            finished: Vec::new(),
            current: None,
            events: 0,
            redo: None,
            until: None,
        }
    }

    /// Um report só.
    pub fn single(report: &Value, book: RuleBook, death_cutoff: u32, tz_hours: f64) -> Result<Self, String> {
        let mut a = Self::new(book, death_cutoff, tz_hours);
        a.add_report(report, None)?;
        Ok(a)
    }

    /// Report da API: `startTime`, `fights`, `masterData { actors abilities }` e, se houver,
    /// `guild { server { region { slug } } }` (a região completa o nome "Fulano-Reino-US").
    /// Os fights entram em `fights`; para juntar reports da mesma noite, use `dedupe`.
    pub fn add_report(&mut self, report: &Value, region: Option<&str>) -> Result<usize, String> {
        let start_time = int(&report["startTime"]);
        if start_time == 0 {
            return Err(crate::i18n::pick("Report do Warcraft Logs sem startTime.", "Warcraft Logs report without startTime."));
        }
        let index = self.sources.len();
        let region = region
            .map(str::to_string)
            .or_else(|| report["guild"]["server"]["region"]["slug"].as_str().map(str::to_string))
            .unwrap_or_default()
            .to_uppercase();

        let mut actors = HashMap::new();
        for a in report["masterData"]["actors"].as_array().into_iter().flatten() {
            let id = int(&a["id"]);
            let game_id = int(&a["gameID"]);
            let name = a["name"].as_str().unwrap_or("?").to_string();
            let (kind, guid, name) = match a["type"].as_str() {
                Some("Player") => {
                    // o log escreve o reino sem espaços: "Fulano-BurningLegion-EU"
                    let server: String = a["server"].as_str().unwrap_or("").chars().filter(|c| !c.is_whitespace()).collect();
                    let full = match (server.is_empty(), region.is_empty()) {
                        (true, _) => name,
                        (false, true) => format!("{name}-{server}"),
                        (false, false) => format!("{name}-{server}-{region}"),
                    };
                    // o gameID do player é o mesmo em qualquer report: o guid casa entre fontes
                    (ActorKind::Player, format!("Player-0-{:08X}", if game_id > 0 { game_id } else { id }), full)
                }
                Some("Pet") => (ActorKind::Pet, format!("Pet-0-0-{index}-{id}-{game_id}-{id:08X}"), name),
                _ => (ActorKind::Npc, format!("Creature-0-0-{index}-{id}-{game_id}-"), name),
            };
            let pet_owner = a["petOwner"].as_i64();
            actors.insert(id, Actor { guid, name, kind, pet_owner });
        }

        let abilities = report["masterData"]["abilities"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| (int(&a["gameID"]), (a["name"].as_str().unwrap_or("?").to_string(), int(&a["type"]))))
            .collect();

        let fights = report["fights"].as_array().into_iter().flatten().filter(|f| int(&f["encounterID"]) > 0);
        self.fights.extend(fights.map(|f| WclFight {
            report: index,
            id: int(&f["id"]),
            encounter_id: int(&f["encounterID"]) as u32,
            name: f["name"].as_str().unwrap_or("?").to_string(),
            difficulty_id: game_difficulty(int(&f["difficulty"]) as u32),
            kill: f["kill"].as_bool().unwrap_or(false),
            start_time: int(&f["startTime"]),
            end_time: int(&f["endTime"]),
            size: int(&f["size"]) as u32,
            abs_start: start_time + int(&f["startTime"]),
        }));
        let code = report["code"].as_str().unwrap_or("").to_string();
        self.sources.push(Source { code, start_time, actors, abilities });
        Ok(index)
    }

    /// Fights de boss de todos os reports, na ordem em que entraram.
    pub fn fights(&self) -> &[WclFight] {
        &self.fights
    }

    pub fn begin_fight(&mut self, report: usize, fight_id: i64) -> Result<(), String> {
        self.start_fight(report, fight_id, false)
    }

    /// O fight de um jogador de referência, só até `cut_ms`: a parte da luta que dá para comparar com o
    /// pull de quem viu menos. Os eventos podem ser só os dele (`reference_filter`). Feche com `finish`.
    pub fn begin_reference(&mut self, report: usize, fight_id: i64, cut_ms: i64) -> Result<(), String> {
        if let Some(f) = self.fights.iter_mut().find(|f| f.report == report && f.id == fight_id) {
            f.end_time = f.end_time.min(f.start_time + cut_ms);
            self.until = Some(f.end_time);
        }
        self.start_fight(report, fight_id, false)
    }

    /// Fight para o replay completo: guarda posições, vida, debuffs e eventos de cada player,
    /// sem o corte de mortes (o mesmo que `analyze_pull_full` faz no log). Feche com `replay`.
    pub fn begin_replay(&mut self, report: usize, fight_id: i64) -> Result<(), String> {
        self.start_fight(report, fight_id, true)
    }

    fn start_fight(&mut self, report: usize, fight_id: i64, replay: bool) -> Result<(), String> {
        self.end_fight();
        let fight = self
            .fights
            .iter()
            .find(|f| f.report == report && f.id == fight_id)
            .cloned()
            .ok_or_else(|| crate::i18n::pick(format!("fight {fight_id} não é de boss"), format!("fight {fight_id} isn't a boss fight")))?;
        let src = &self.sources[report];
        let t = fight.abs_start;
        let start = [
            "ENCOUNTER_START".to_string(),
            fight.encounter_id.to_string(),
            fight.name.clone(),
            fight.difficulty_id.to_string(),
            fight.size.to_string(),
        ];
        let f: Vec<&str> = start.iter().map(String::as_str).collect();
        // kill: sem corte de mortes (a raid seguiu e matou o boss, o resto da luta conta)
        let cutoff = if fight.kill || replay { 0 } else { self.death_cutoff };
        let mut b = PullBuilder::start(&f, t, &format_timestamp(t, self.tz_hours), self.tz_hours, &self.book, cutoff);
        if replay {
            b = b.capture_fight(&self.data);
        }
        for a in src.actors.values().filter(|a| a.kind == ActorKind::Pet) {
            if let Some(owner) = a.pet_owner.and_then(|o| src.actors.get(&o)).filter(|o| o.kind == ActorKind::Player) {
                b.set_pet_owner(&a.guid, &owner.guid);
            }
        }
        // wipe: guarda o fight para relê-lo se houver call de wipe
        self.redo = (!fight.kill && !replay).then(Redo::default);
        self.current = Some((fight, b));
        Ok(())
    }

    /// Builder do fight do zero, sem corte de mortes e cortando em `cut_at` (a call de wipe).
    fn rebuild(&self, fight: &WclFight, redo: &Redo, cut_at: i64) -> PullBuilder {
        let src = &self.sources[fight.report];
        let t = fight.abs_start;
        let start = [
            "ENCOUNTER_START".to_string(),
            fight.encounter_id.to_string(),
            fight.name.clone(),
            fight.difficulty_id.to_string(),
            fight.size.to_string(),
        ];
        let f: Vec<&str> = start.iter().map(String::as_str).collect();
        let mut b = PullBuilder::start(&f, t, &format_timestamp(t, self.tz_hours), self.tz_hours, &self.book, 0).with_cut_at(cut_at);
        for a in src.actors.values().filter(|a| a.kind == ActorKind::Pet) {
            if let Some(owner) = a.pet_owner.and_then(|o| src.actors.get(&o)).filter(|o| o.kind == ActorKind::Player) {
                b.set_pet_owner(&a.guid, &owner.guid);
            }
        }
        for (guid, spec, setup) in &redo.combatants {
            b.set_combatant(guid, *spec, setup.clone());
        }
        for (t, line) in &redo.lines {
            let f: Vec<&str> = line.split(REDO_SEP).collect();
            b.feed(&f, *t, &self.data);
        }
        b
    }

    /// Uma página de `events.data` do fight atual.
    pub fn push_events(&mut self, events: &[Value]) {
        let Some((fight, b)) = self.current.as_mut() else { return };
        let src = &self.sources[fight.report];
        let mut fields: Vec<String> = Vec::with_capacity(48);
        for e in events {
            if self.until.is_some_and(|u| int(&e["timestamp"]) > u) {
                continue;
            }
            self.events += 1;
            let t = src.start_time + int(&e["timestamp"]);
            if e["type"] == "combatantinfo" {
                if let Some((guid, spec, setup)) = combatant(&src.actors, e) {
                    if let Some(r) = self.redo.as_mut() {
                        r.combatants.push((guid.clone(), spec, setup.clone()));
                    }
                    b.set_combatant(&guid, spec, setup);
                }
                continue;
            }
            fields.clear();
            if !to_fields(&src.actors, &src.abilities, e, &mut fields) {
                continue;
            }
            if let Some(r) = self.redo.as_mut() {
                r.lines.push((t, fields.join(&REDO_SEP.to_string())));
            }
            let f: Vec<&str> = fields.iter().map(String::as_str).collect();
            b.feed(&f, t, &self.data);
        }
    }

    /// Os eventos de um fight como campos de linha do log, sem passar pelo motor (`probe`):
    /// `out(t em epoch ms, campos)`.
    pub(crate) fn each_line(&self, report: usize, events: &[Value], mut out: impl FnMut(i64, &[&str])) {
        let Some(src) = self.sources.get(report) else { return };
        let mut fields: Vec<String> = Vec::with_capacity(48);
        for e in events {
            if e["type"] == "combatantinfo" {
                continue;
            }
            fields.clear();
            if !to_fields(&src.actors, &src.abilities, e, &mut fields) {
                continue;
            }
            let f: Vec<&str> = fields.iter().map(String::as_str).collect();
            out(src.start_time + int(&e["timestamp"]), &f);
        }
    }

    pub fn end_fight(&mut self) {
        let Some((fight, b)) = self.current.take() else { return };
        let t = self.sources[fight.report].start_time + fight.end_time;
        let end = [
            "ENCOUNTER_END".to_string(),
            fight.encounter_id.to_string(),
            fight.name.clone(),
            fight.difficulty_id.to_string(),
            fight.size.to_string(),
            if fight.kill { "1" } else { "0" }.to_string(),
        ];
        let f: Vec<&str> = end.iter().map(String::as_str).collect();
        let id = self.finished.len();
        let mut fp = b.finish(Some((&f, t)), id, &self.data);
        // call de wipe antes do corte (ou sem corte): relê o fight parando nela
        let redo = self.redo.take();
        if let (Some(redo), Some(call)) = (redo, fp.pull.wipe_call.clone().filter(|c| crate::wipecall::applies(c, fp.pull.cutoff_t))) {
            fp = self.rebuild(&fight, &redo, call.t).finish(Some((&f, t)), id, &self.data);
            fp.pull.wipe_call = Some(crate::wipecall::reread(call, fp.pull.wipe_call.take()));
        }
        // o replay acha o fight de novo por aqui (no log local é o arquivo e o byte do início)
        let code = &self.sources[fight.report].code;
        if !code.is_empty() {
            fp.pull.log_file = Some(format!("wcl:{code}"));
            fp.pull.log_offset = Some(fight.id as u64);
        }
        self.finished.push(fp);
    }

    /// Fecha o fight de `begin_replay` e devolve o pull com o replay (`Pull.fight`).
    pub fn replay(mut self) -> Option<crate::Pull> {
        self.end_fight();
        let (mut pulls, _) = finalize(self.finished, &self.data);
        pulls.pop()
    }

    pub fn finish(mut self) -> LogReport {
        self.end_fight();
        // pulls de reports diferentes: a numeração e o contexto entre pulls seguem o horário
        self.finished.sort_by_key(|fp| fp.pull.start_ms);
        let (pulls, ignored_short_pulls) = finalize(self.finished, &self.data);
        LogReport {
            file: String::new(),
            log_version: None,
            advanced_logging: true,
            lines: self.events,
            parse_ms: 0,
            pulls,
            death_cutoff: self.death_cutoff,
            ignored_short_pulls,
            rule_errors: self.book.errors.iter().chain(&crate::rotation::RotationBook::embedded().errors).cloned().collect(),
            local_logs: Vec::new(),
            wcl_pulls: 0,
            save_error: None,
        }
    }
}

/// Unidade de um evento: guid, nome e flags (NPC por instância, reação pelo lado do evento).
fn unit(actors: &HashMap<i64, Actor>, e: &Value, side: &str) -> Option<(String, String, &'static str)> {
    // -1 é o ator "Environment": no log, origem vazia (nil)
    let id = int(&e[format!("{side}ID")]);
    if id == -1 {
        return None;
    }
    let a = actors.get(&id)?;
    Some(match a.kind {
        ActorKind::Player => (a.guid.clone(), a.name.clone(), FLAGS_PLAYER),
        ActorKind::Pet => (a.guid.clone(), a.name.clone(), FLAGS_PET),
        ActorKind::Npc => {
            let instance = int(&e[format!("{side}Instance")]);
            let friendly = e[format!("{side}IsFriendly")].as_bool().unwrap_or(false);
            (format!("{}{:010X}", a.guid, instance), a.name.clone(), if friendly { FLAGS_FRIENDLY_NPC } else { FLAGS_ENEMY })
        }
    })
}

fn ability(abilities: &HashMap<i64, (String, i64)>, id: i64) -> (String, String) {
    let (name, school) = abilities.get(&id).cloned().unwrap_or_else(|| (format!("Spell {id}"), 1));
    (name, format!("0x{school:x}"))
}

/// Bloco advanced (19 campos, como no 12.x) a partir dos recursos do evento
/// (`includeResources`): HP e posição de quem `resourceActor` indica (1 = origem, 2 = alvo).
fn advanced(actors: &HashMap<i64, Actor>, e: &Value, src: &str, dst: &str, out: &mut Vec<String>) {
    let max_hp = int(&e["maxHitPoints"]);
    if max_hp <= 0 {
        return;
    }
    let (guid, actor_id) = if int(&e["resourceActor"]) == 1 { (src, int(&e["sourceID"])) } else { (dst, int(&e["targetID"])) };
    let owner = actors
        .get(&actor_id)
        .and_then(|a| a.pet_owner)
        .and_then(|o| actors.get(&o))
        .map_or(NIL_GUID.to_string(), |o| o.guid.clone());
    // o WCL guarda a posição em centésimos de jarda e com os eixos girados: (x, y) = (-yLog, xLog)
    let (x, y) = (int(&e["y"]) as f64 / 100.0, -int(&e["x"]) as f64 / 100.0);
    let facing = e["facing"].as_f64().filter(|angle| angle.is_finite())
        .map(|angle| (-angle / 100.0 - std::f64::consts::FRAC_PI_2).rem_euclid(std::f64::consts::TAU));
    // recurso principal (mana primeiro: o healer tem mana e às vezes outro recurso junto)
    let res = e["classResources"].as_array().and_then(|rs| rs.iter().find(|r| int(&r["type"]) == 0).or_else(|| rs.first()));
    let power = |k: &str| res.map_or(0, |r| int(&r[k])).to_string();
    out.extend([
        guid.to_string(),
        owner,
        int(&e["hitPoints"]).to_string(),
        max_hp.to_string(),
        int(&e["attackPower"]).to_string(),
        int(&e["spellPower"]).to_string(),
        int(&e["armor"]).to_string(),
        int(&e["absorb"]).to_string(),
        "0".into(),
        "0".into(),
        power("type"),
        power("amount"),
        power("max"),
        "0".into(),
        format!("{x:.2}"),
        format!("{y:.2}"),
        int(&e["mapID"]).to_string(),
        facing.map_or_else(|| "nil".into(), |angle| format!("{angle:.4}")),
        int(&e["itemLevel"]).max(1).to_string(),
    ]);
}

/// Evento da API -> campos de uma linha do combat log. `false` = evento que o motor não usa.
fn to_fields(actors: &HashMap<i64, Actor>, abilities: &HashMap<i64, (String, i64)>, e: &Value, out: &mut Vec<String>) -> bool {
    let kind = e["type"].as_str().unwrap_or("");
    if kind == "death" && e["feign"].as_bool() == Some(true) {
        return false;
    }
    let src = unit(actors, e, "source");
    let dst = unit(actors, e, "target");
    let (src_guid, src_name, src_flags) = src.clone().unwrap_or((NIL_GUID.into(), "nil".into(), FLAGS_NONE));
    let (dst_guid, dst_name, dst_flags) = dst.clone().unwrap_or((NIL_GUID.into(), "nil".into(), FLAGS_NONE));
    let spell_id = int(&e["abilityGameID"]);
    let (spell_name, school) = ability(abilities, spell_id);
    let tick = e["tick"].as_bool().unwrap_or(false);

    if kind == "absorbed" {
        return absorbed_fields(actors, abilities, e, out);
    }
    let event = match kind {
        // golpe absorvido inteiro: no log é *_MISSED (ABSORB); aqui só interessa o que o escudo de um inimigo segurou
        "damage" if int(&e["amount"]) == 0 => {
            if int(&e["absorbed"]) <= 0 || dst_flags != FLAGS_ENEMY {
                return false;
            }
            match (spell_id, tick) {
                (1, _) => "SWING_MISSED",
                (_, true) => "SPELL_PERIODIC_MISSED",
                _ => "SPELL_MISSED",
            }
        }
        // queda, lava, afogamento...; magias sem origem (sourceID -1 também) são SPELL_DAMAGE
        "damage" if int(&e["sourceID"]) == -1 && (1..100).contains(&spell_id) => "ENVIRONMENTAL_DAMAGE",
        "damage" if spell_id == 1 => "SWING_DAMAGE",
        "damage" if tick => "SPELL_PERIODIC_DAMAGE",
        "damage" => "SPELL_DAMAGE",
        "heal" if tick => "SPELL_PERIODIC_HEAL",
        "heal" => "SPELL_HEAL",
        "cast" => "SPELL_CAST_SUCCESS",
        // começo de cast / empower (o app não baixa; os tops da calibração da rotação sim)
        "begincast" => "SPELL_CAST_START",
        "empowerstart" => "SPELL_EMPOWER_START",
        "applybuff" | "applydebuff" => "SPELL_AURA_APPLIED",
        "removebuff" | "removedebuff" => "SPELL_AURA_REMOVED",
        "applybuffstack" | "applydebuffstack" => "SPELL_AURA_APPLIED_DOSE",
        "removebuffstack" | "removedebuffstack" => "SPELL_AURA_REMOVED_DOSE",
        "interrupt" => "SPELL_INTERRUPT",
        "dispel" => "SPELL_DISPEL",
        "summon" => "SPELL_SUMMON",
        "resourcechange" => "SPELL_ENERGIZE",
        "death" => "UNIT_DIED",
        "resurrect" => "SPELL_RESURRECT",
        _ => return false,
    };
    out.extend([event.to_string(), src_guid.clone(), src_name, src_flags.into(), "0x0".into(), dst_guid.clone(), dst_name, dst_flags.into(), "0x0".into()]);

    match event {
        "UNIT_DIED" => {
            // UNIT_DIED não tem origem; o morto é o alvo
            out[1] = NIL_GUID.into();
            out[2] = "nil".into();
            out[3] = FLAGS_NONE.into();
            out.push("0".into());
        }
        "SWING_MISSED" => missed_suffix(e, out),
        "SWING_DAMAGE" | "ENVIRONMENTAL_DAMAGE" => {
            advanced(actors, e, &src_guid, &dst_guid, out);
            if event == "ENVIRONMENTAL_DAMAGE" {
                out.push(spell_name);
            }
            damage_suffix(e, &school, out);
        }
        _ => {
            out.extend([spell_id.to_string(), spell_name, school.clone()]);
            match event {
                "SPELL_DAMAGE" | "SPELL_PERIODIC_DAMAGE" => {
                    advanced(actors, e, &src_guid, &dst_guid, out);
                    damage_suffix(e, &school, out);
                }
                "SPELL_MISSED" | "SPELL_PERIODIC_MISSED" => missed_suffix(e, out),
                "SPELL_HEAL" | "SPELL_PERIODIC_HEAL" => {
                    advanced(actors, e, &src_guid, &dst_guid, out);
                    // 12.x: amount, baseAmount, overheal, absorbed, critical; no WCL amount já é o efetivo
                    let (amount, overheal) = (int(&e["amount"]), int(&e["overheal"]));
                    let total = (amount + overheal).to_string();
                    out.extend([total.clone(), total, overheal.to_string(), int(&e["absorbed"]).to_string(), "nil".into()]);
                }
                "SPELL_CAST_SUCCESS" => advanced(actors, e, &src_guid, &dst_guid, out),
                "SPELL_ENERGIZE" => {
                    advanced(actors, e, &src_guid, &dst_guid, out);
                    // amount, overEnergize, powerType, maxPower (no WCL o resourceChange já inclui o desperdício;
                    // no log o amount vem sem ele)
                    out.extend([(int(&e["resourceChange"]) - int(&e["waste"])).max(0).to_string(), int(&e["waste"]).to_string(), int(&e["resourceChangeType"]).to_string(), int(&e["maxResourceAmount"]).to_string()]);
                }
                "SPELL_AURA_APPLIED" | "SPELL_AURA_REMOVED" => out.push(aura_type(kind).into()),
                "SPELL_AURA_APPLIED_DOSE" | "SPELL_AURA_REMOVED_DOSE" => {
                    out.push(aura_type(kind).into());
                    out.push(int(&e["stack"]).to_string());
                }
                "SPELL_INTERRUPT" | "SPELL_DISPEL" => {
                    let extra = int(&e["extraAbilityGameID"]);
                    let (extra_name, extra_school) = ability(abilities, extra);
                    out.extend([extra.to_string(), extra_name, extra_school]);
                    if event == "SPELL_DISPEL" {
                        out.push(if e["isBuff"].as_bool().unwrap_or(false) { "BUFF" } else { "DEBUFF" }.into());
                    }
                }
                _ => {}
            }
        }
    }
    true
}

/// `absorbed` (escudo segurou dano) -> SPELL_ABSORBED: atacante -> alvo, spell do golpe (fora corpo a
/// corpo), quem pôs o escudo, spell do escudo, valor absorvido.
fn absorbed_fields(actors: &HashMap<i64, Actor>, abilities: &HashMap<i64, (String, i64)>, e: &Value, out: &mut Vec<String>) -> bool {
    let Some((caster_guid, caster_name, caster_flags)) = unit(actors, e, "source") else { return false };
    let (dst_guid, dst_name, dst_flags) = unit(actors, e, "target").unwrap_or((NIL_GUID.into(), "nil".into(), FLAGS_NONE));
    let (att_guid, att_name, att_flags) = unit(actors, e, "attacker").unwrap_or((NIL_GUID.into(), "nil".into(), FLAGS_NONE));
    out.extend(["SPELL_ABSORBED".to_string(), att_guid, att_name, att_flags.into(), "0x0".into(), dst_guid, dst_name, dst_flags.into(), "0x0".into()]);
    let attack = int(&e["extraAbilityGameID"]);
    if attack > 1 {
        let (name, school) = ability(abilities, attack);
        out.extend([attack.to_string(), name, school]);
    }
    let shield = int(&e["abilityGameID"]);
    let (name, school) = ability(abilities, shield);
    let amount = int(&e["amount"]).to_string();
    out.extend([caster_guid, caster_name, caster_flags.into(), "0x0".into(), shield.to_string(), name, school, amount.clone(), amount, "nil".into()]);
    true
}

fn aura_type(kind: &str) -> &'static str {
    if kind.contains("debuff") {
        "DEBUFF"
    } else {
        "BUFF"
    }
}

/// Golpe que o escudo segurou inteiro: missType, isOffHand, amountMissed, baseAmount, critical
fn missed_suffix(e: &Value, out: &mut Vec<String>) {
    let absorbed = int(&e["absorbed"]);
    let crit = if int(&e["hitType"]) == 2 { "1" } else { "nil" };
    out.extend(["ABSORB".into(), "nil".into(), absorbed.to_string(), int(&e["unmitigatedAmount"]).max(absorbed).to_string(), crit.into()]);
}

/// amount, baseAmount, overkill, school, resisted, blocked, absorbed, critical, glancing, crushing
fn damage_suffix(e: &Value, school: &str, out: &mut Vec<String>) {
    // no WCL o amount não inclui o overkill; no log, inclui
    let overkill = e.get("overkill").map_or(-1, int);
    let amount = int(&e["amount"]) + overkill.max(0);
    out.extend([
        amount.to_string(),
        int(&e["unmitigatedAmount"]).max(amount).to_string(),
        overkill.to_string(),
        school.to_string(),
        int(&e["resisted"]).to_string(),
        int(&e["blocked"]).to_string(),
        int(&e["absorbed"]).to_string(),
        if int(&e["hitType"]) == 2 { "1" } else { "nil" }.into(),
        "nil".into(),
        "nil".into(),
    ]);
}

/// Evento `combatantinfo`: spec, atributos, talentos e equipamento do player.
fn combatant(actors: &HashMap<i64, Actor>, e: &Value) -> Option<(String, Option<u32>, Setup)> {
    let a = actors.get(&int(&e["sourceID"])).filter(|a| a.kind == ActorKind::Player)?;
    let n = |k: &str| int(&e[k]).max(0) as u32;
    let spec = Some(n("specID")).filter(|&s| s > 0);
    let stats = SetupStats {
        strength: n("strength"),
        agility: n("agility"),
        stamina: n("stamina"),
        intellect: n("intellect"),
        crit: n("critMelee").max(n("critSpell")).max(n("critRanged")),
        haste: n("hasteMelee").max(n("hasteSpell")).max(n("hasteRanged")),
        mastery: n("mastery"),
        versatility: n("versatilityDamageDone"),
        leech: n("leech"),
        avoidance: n("avoidance"),
        speed: n("speed"),
    };
    let talents = e["talentTree"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| [int(&t["nodeID"]) as u32, int(&t["id"]) as u32, int(&t["rank"]) as u32])
        .collect();
    let items: Vec<GearItem> = e["gear"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, g)| int(&g["id"]) > 0)
        .map(|(slot, g)| GearItem {
            slot: g.get("slot").map_or(slot as i64, int) as u8,
            item_id: int(&g["id"]) as u32,
            ilvl: int(&g["itemLevel"]) as u32,
            enchant: Some(int(&g["permanentEnchant"]) as u32).filter(|&v| v > 0),
            gems: g["gems"].as_array().into_iter().flatten().map(|x| int(&x["id"]) as u32).filter(|&v| v > 0).collect(),
            bonus_ids: g["bonusIDs"].as_array().into_iter().flatten().map(|x| int(x) as u32).filter(|&v| v > 0).collect(),
        })
        .collect();
    let auras = e["auras"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|x| int(&x["ability"]) > 0)
        .map(|x| StartAura {
            spell_id: int(&x["ability"]) as u32,
            name: x["name"].as_str().map(str::to_string),
            source: actors.get(&int(&x["source"])).map(|s| s.guid.clone()),
        })
        .collect();
    let faction = e["faction"].as_i64().map(|v| v as u8);
    Some((a.guid.clone(), spec, Setup { stats, item_level: crate::setup::item_level(&items), items, talents, faction, auras }))
}

/// Tipos de evento que o motor não usa (fora daqui, só o que vira linha do log).
const SKIP_TYPES: &[&str] = &[
    "refreshbuff",
    "refreshdebuff",
    "begincast",
    "absorbed",
    "healabsorbed",
    "extraattacks",
    "empowerstart",
    "empowerend",
    "create",
    "encounterstart",
    "encounterend",
];

/// Campos que o conversor lê (o resto — classResources, buffs, ... — é descartado).
const KEEP_FIELDS: &[&str] = &[
    "timestamp",
    "type",
    "feign",
    "sourceID",
    "targetID",
    "sourceInstance",
    "targetInstance",
    "abilityGameID",
    "extraAbilityGameID",
    "amount",
    "overkill",
    "absorbed",
    "overheal",
    "unmitigatedAmount",
    "resisted",
    "blocked",
    "hitType",
    "tick",
    "stack",
    "isBuff",
    "resourceActor",
    "hitPoints",
    "maxHitPoints",
    "attackPower",
    "spellPower",
    "armor",
    "absorb",
    "x",
    "y",
    "facing",
    "mapID",
    "itemLevel",
    // resourcechange (recurso da rotação: ganho e desperdício)
    "resourceChange",
    "resourceChangeType",
    "waste",
    "maxResourceAmount",
];

/// Só o que interessa de uma página de eventos.
pub fn slim_events(events: Vec<Value>) -> Vec<Value> {
    events
        .into_iter()
        .filter(|e| !SKIP_TYPES.contains(&e["type"].as_str().unwrap_or("")))
        .map(|e| match e {
            Value::Object(o) if o.get("type").and_then(Value::as_str) != Some("combatantinfo") => {
                Value::Object(o.into_iter().filter(|(k, _)| KEEP_FIELDS.contains(&k.as_str())).collect::<Map<_, _>>())
            }
            other => other,
        })
        .collect()
}

/// Fatias de tempo em que os eventos de um fight são baixados em paralelo. A API atende umas 4
/// consultas de cada vez por token: com 8, cada uma demora o dobro e o total não cai.
pub const EVENT_SLICES: i64 = 4;
/// Fatia mais curta que vale uma consulta a mais (fight curto vai numa fatia só).
const MIN_SLICE_MS: i64 = 30_000;

/// `(início, fim)` das fatias de um fight (tempos do report, ms), em ordem e sem buraco.
pub fn event_slices(start: i64, end: i64) -> Vec<(i64, i64)> {
    let n = ((end - start) / MIN_SLICE_MS).clamp(1, EVENT_SLICES);
    let len = (end - start) / n;
    (0..n).map(|i| (start + i * len, if i == n - 1 { end } else { start + (i + 1) * len })).collect()
}

/// `filterExpression` da consulta de eventos: o servidor já deixa de fora os tipos que
/// `slim_events` descartaria (uns 20% dos eventos).
pub fn events_filter() -> String {
    let types: Vec<String> = SKIP_TYPES.iter().map(|t| format!("\"{t}\"")).collect();
    format!("type not in ({})", types.join(","))
}

/// `filterExpression` de um jogador de referência: o que ele e os pets fazem, o que cai nele, as mortes e os
/// casts do boss. O dano de um colega (`mate`) entra para o tempo parado: sem ele, um boss que ninguém
/// acerta por uns segundos parece fora de alcance.
pub fn reference_filter(name: &str, mate: &str) -> String {
    let quoted = |s: &str| format!("\"{}\"", s.replace(['"', '\\'], ""));
    let me = quoted(name);
    let mut any = vec![
        format!("source.name={me}"),
        format!("source.owner.name={me}"),
        format!("target.name={me}"),
        "type in (\"death\",\"combatantinfo\")".to_string(),
        "(type in (\"cast\",\"begincast\") and source.disposition=\"enemy\")".to_string(),
    ];
    if !mate.is_empty() {
        any.push(format!("(type=\"damage\" and source.name={})", quoted(mate)));
    }
    format!("{} and ({})", events_filter(), any.join(" or "))
}

/// Uma página de uma fatia, só com o que interessa. `slice_end` = fim de uma fatia que não é a
/// última: o `endTime` da API inclui o instante final, e a fatia seguinte começa nele.
pub fn slim_slice_page(events: Vec<Value>, slice_end: Option<i64>) -> Vec<Value> {
    let mut v = slim_events(events);
    if let Some(end) = slice_end {
        v.retain(|e| e["timestamp"].as_f64().is_some_and(|t| t < end as f64));
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report() -> Value {
        json!({
            "code": "abcd1234",
            "startTime": 1_790_730_000_000i64,
            "guild": { "server": { "region": { "slug": "us" } } },
            "fights": [
                { "id": 1, "encounterID": 0, "name": "Trash", "difficulty": 0, "kill": true, "startTime": 0, "endTime": 5000, "size": 20 },
                { "id": 2, "encounterID": 3470, "name": "Nek'zali the Soulcoiler", "difficulty": 5, "kill": false, "startTime": 10_000, "endTime": 100_000, "size": 20 }
            ],
            "masterData": {
                "actors": [
                    { "id": 5, "gameID": 111, "name": "Fulano", "server": "Azralon", "type": "Player", "subType": "Mage" },
                    { "id": 6, "gameID": 222, "name": "Ciclano", "server": "Burning Legion", "type": "Player", "subType": "Priest" },
                    { "id": 7, "gameID": 416, "name": "Imp", "type": "Pet", "petOwner": 5 },
                    { "id": 30, "gameID": 250000, "name": "Nek'zali", "type": "NPC" }
                ],
                "abilities": [
                    { "gameID": 1, "name": "Melee", "type": 1 },
                    { "gameID": 133, "name": "Fireball", "type": 4 },
                    { "gameID": 1284034, "name": "Uncoiled Rage", "type": 32 }
                ]
            }
        })
    }

    fn fight(report: usize, id: i64, encounter_id: u32, abs_start: i64) -> WclFight {
        WclFight { report, id, encounter_id, name: String::new(), difficulty_id: 16, kill: false, start_time: 0, end_time: 0, size: 20, abs_start }
    }

    /// A referência é lida só até o corte do nosso pull, e o que vem depois não conta.
    #[test]
    fn a_reference_stops_at_the_cut() {
        let hit = |t: i64, crit: i64| json!({ "type": "damage", "timestamp": t, "sourceID": 5, "targetID": 30, "abilityGameID": 133, "amount": 1000, "hitType": crit });
        let mut a = WclAnalyzer::new(RuleBook::default(), 0, 0.0);
        a.add_report(&report(), None).unwrap();
        a.begin_reference(0, 2, 60_000).unwrap();
        a.push_events(&[hit(11_000, 1), hit(20_000, 2), hit(70_000, 1), hit(70_001, 1)]);
        let pull = a.finish().pulls.pop().unwrap();
        assert_eq!((pull.duration_ms, pull.players.len()), (60_000, 1));
        let s = &pull.players[0].damage_by_spell[0];
        assert_eq!((s.amount, s.hits, s.crits, s.crit_amount), (3000, 3, 1, 1000));
        assert!(a_filter_is_quoted());
    }

    #[test]
    fn a_potion_taken_before_the_pull_counts_at_zero() {
        let aura = |t: i64, kind: &str, id: i64| json!({ "type": kind, "timestamp": t, "sourceID": 5, "targetID": 5, "abilityGameID": id });
        let hit = json!({ "type": "damage", "timestamp": 11_000, "sourceID": 5, "targetID": 30, "abilityGameID": 133, "amount": 1000, "hitType": 1 });
        let mut a = WclAnalyzer::new(RuleBook::default(), 0, 0.0);
        a.add_report(&report(), None).unwrap();
        a.begin_reference(0, 2, 60_000).unwrap();
        a.push_events(&[hit, aura(38_000, "removebuff", 1236616), aura(38_500, "removebuff", 1250533)]);
        let casts = a.finish().pulls.pop().unwrap().players.remove(0).casts;
        assert_eq!(casts.iter().map(|c| (c.spell_id, c.times.clone())).collect::<Vec<_>>(), vec![(1236616, vec![0])]);
    }

    fn a_filter_is_quoted() -> bool {
        let f = reference_filter("Fula\"no", "");
        f.contains("source.name=\"Fulano\"") && !f.contains("type=\"damage\"")
    }

    #[test]
    fn wcl_facing_is_rotated_and_clockwise_not_the_log_angle() {
        for (angle, expected) in [(-157.079632679, 0.0), (-314.159265359, std::f64::consts::FRAC_PI_2), (-487.0, 3.2992), (-757.0, 5.9992)] {
            let event = json!({ "maxHitPoints": 100, "hitPoints": 100, "resourceActor": 1, "sourceID": 5,
                "x": 3492, "y": 114576, "facing": angle });
            let mut out = Vec::new();
            advanced(&HashMap::new(), &event, "Player-1-A", NIL_GUID, &mut out);
            let facing = out[17].parse::<f64>().unwrap();
            let difference = facing - expected;
            assert!(difference.sin().atan2(difference.cos()).abs() < 0.0001, "{facing} vs {expected}");
            assert_eq!((&out[14], &out[15]), (&"1145.76".to_string(), &"-34.92".to_string()));
        }
    }

    #[test]
    fn missing_heading_is_not_fabricated_as_zero_but_positions_survive() {
        let mut out = Vec::new();
        advanced(&HashMap::new(), &json!({ "maxHitPoints": 100, "x": 1000, "y": 2000 }), NIL_GUID, "Player-1-A", &mut out);
        assert_eq!(out[17], "nil");
        let fields: Vec<&str> = out.iter().map(String::as_str).collect();
        assert!(crate::analysis::advanced_at(&fields, 0).is_some());
    }

    #[test]
    fn coiled_fight_19_cached_wcl_heading_keeps_watched_ghost_still() {
        let cfg: crate::gaze::GazeDetect = serde_json::from_value(json!({
            "fixate_aura": 1285911, "fixate_cast": 1285911, "hit_aura": 1310744,
            "sim": { "name": "Manifestation of Dread", "speed": 4, "half_angle": 35,
                "delay_ms": 2500, "stun_ms": 1500 }
        })).unwrap();
        let samples = [
            (213, 455, 113557, -608), (537, 432, 113506, -617),
            (919, 161, 113505, -629), (1333, 13, 113438, -629),
            (1877, 13, 113438, -629), (2281, -125, 113408, -630),
            (2749, -153, 113319, -630), (3219, -198, 113319, -630),
            (3770, -593, 113304, -646), (4341, -731, 113349, -646),
            (5001, -731, 113349, -646), (5327, -731, 113349, -646),
            (5847, -731, 113349, -646), (6255, -731, 113349, -646),
            (6624, -731, 113349, -646), (7172, -731, 113349, -646),
            (7441, -731, 113349, -646), (7893, -731, 113349, -646),
            (8193, -731, 113349, -646), (8766, -731, 113349, -646),
            (9285, -320, 113575, -646), (9761, -425, 114283, -634),
        ];
        let mut corrected = crate::gaze::GazeLog::default();
        let mut previous = crate::gaze::GazeLog::default();
        for log in [&mut corrected, &mut previous] {
            log.on_enemy_cast(&cfg, "Ghost", 1285911, 1145.76, -42.68);
            log.on_aura(&cfg, "Ghost", 1285911, "Player-1-A", "Player", true, 0);
        }
        for (timestamp, x, y, heading) in samples {
            let mut fields = Vec::new();
            advanced(&HashMap::new(), &json!({ "maxHitPoints": 100, "resourceActor": 1,
                "x": x, "y": y, "facing": heading }), "Player-1-A", NIL_GUID, &mut fields);
            let (x, y) = (fields[14].parse().unwrap(), fields[15].parse().unwrap());
            corrected.on_player_pos("Player-1-A", x, y, fields[17].parse().unwrap(), timestamp);
            previous.on_player_pos("Player-1-A", x, y, heading as f32 / 100.0, timestamp);
        }
        for log in [&mut corrected, &mut previous] {
            log.on_aura(&cfg, "Ghost", 1285911, "Player-1-A", "Player", false, 10_000);
        }
        assert!(crate::gaze::paths(&cfg, &corrected, &[])[0].moved() < 0.01);
        assert!(crate::gaze::paths(&cfg, &previous, &[])[0].moved() > 10.0);
    }

    #[test]
    fn one_copy_of_each_pull_from_the_most_complete_report() {
        // report 1 cobre mais; o 0 tem um pull que falta no 1 (e o relógio 2s atrasado)
        let fights = vec![
            fight(0, 1, 3470, 1_000),
            fight(0, 2, 3470, 60_000),
            fight(1, 7, 3470, 2_000),
            fight(1, 8, 3445, 120_000),
            fight(1, 9, 3445, 200_000),
        ];
        let got: Vec<(usize, i64)> = dedupe(&fights).iter().map(|f| (f.report, f.id)).collect();
        assert_eq!(got, vec![(1, 7), (0, 2), (1, 8), (1, 9)]);
    }

    #[test]
    fn local_log_first_then_only_the_missing_pulls() {
        // log do PC: 2 pulls do Nek'zali (a dificuldade pode vir diferente entre as fontes)
        let mut a = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
        a.begin_fight(0, 2).unwrap();
        let local = a.finish().pulls;
        assert_eq!(local.len(), 1);
        let start = local[0].start_ms;
        assert!(covered_by(&local, 3470, start + 1_800), "mesmo pull, relógio de outro PC");
        assert!(!covered_by(&local, 3470, start + 60_000), "outro pull do mesmo boss");
        assert!(!covered_by(&local, 3445, start), "outro boss");

        let mut later = local[0].clone();
        later.start_ms += 600_000;
        let merged = crate::merge_pulls(vec![later, local[0].clone()]);
        assert_eq!(merged.iter().map(|p| (p.id, p.pull_number)).collect::<Vec<_>>(), vec![(0, 1), (1, 2)]);
        assert_eq!(merged[0].start_ms, start);
    }

    #[test]
    fn missing_fights_before_the_analysis_match_covered_by() {
        let long = |id, encounter_id, abs_start| WclFight { end_time: 60_000, ..fight(0, id, encounter_id, abs_start) };
        let pull = |encounter_id, start_ms, sure| LocalPull { encounter_id, start_ms, sure };
        let ids = |v: Vec<WclFight>| v.iter().map(|f| f.id).collect::<Vec<_>>();
        let night = (0, 2_000_000);
        let fights = [long(1, 7, 100_000), long(2, 7, 200_000), fight(0, 3, 7, 300_000), long(4, 8, 400_000), long(5, 8, 500_000)];
        // na tolerância (19,999 s sim, 20 s não), outro boss no mesmo horário, wipe curto fora
        let log = vec![pull(7, 119_999, true), pull(7, 180_000, true), pull(7, 400_000, true)];
        assert_eq!(ids(missing_before_analysis(&fights, &[log], night).unwrap()), [2, 4, 5]);
        assert_eq!(ids(missing_before_analysis(&fights, &[], night).unwrap()), [1, 2, 4, 5]);
        // o segundo log repete o pull do primeiro com 15 s a mais: vale o do primeiro
        let logs = [vec![pull(7, 170_000, true)], vec![pull(7, 185_000, true)]];
        assert_eq!(ids(missing_before_analysis(&fights, &logs, night).unwrap()), [1, 2, 4, 5]);
        // pull sem fim: só atrapalha perto de um fight do mesmo boss
        assert!(missing_before_analysis(&fights, &[vec![pull(8, 401_000, false)]], night).is_none());
        assert_eq!(ids(missing_before_analysis(&fights, &[vec![pull(8, 900_000, false)]], night).unwrap()), [1, 2, 4, 5]);
        assert_eq!(ids(missing_before_analysis(&fights, &[vec![pull(8, 401_000, false)]], (0, 400_500)).unwrap()), [1, 2, 4, 5], "fora da noite");

        // sorteados: o mesmo que filtrar os pulls analisados com `covered_by`, log a log
        let mut a = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
        a.begin_fight(0, 2).unwrap();
        let model = a.finish().pulls.remove(0);
        let mut seed = 7u64;
        let mut random = |n: i64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            ((seed >> 33) as i64) % n
        };
        for _ in 0..300 {
            let mut fights: Vec<WclFight> = (0..12).map(|i| long(i, 7 + random(2) as u32, random(400_000))).collect();
            fights.sort_by_key(|f| f.abs_start);
            let night = (random(50_000), 350_000 + random(50_000));
            let logs: Vec<Vec<LocalPull>> = (0..1 + random(3)).map(|_| (0..6).map(|_| pull(7 + random(2) as u32, random(400_000), true)).collect()).collect();
            let mut local: Vec<crate::Pull> = Vec::new();
            for log in &logs {
                let pulls = log.iter().map(|p| crate::Pull { encounter_id: p.encounter_id, start_ms: p.start_ms, ..model.clone() });
                let fresh: Vec<_> = pulls.filter(|p| p.start_ms >= night.0 && p.start_ms <= night.1 && !covered_by(&local, p.encounter_id, p.start_ms)).collect();
                local.extend(fresh);
            }
            assert_eq!(ids(missing_before_analysis(&fights, &logs, night).unwrap()), ids(missing_fights(&fights, |e, at| covered_by(&local, e, at))));
        }
    }

    #[test]
    fn converts_events_into_a_pull() {
        let mut a = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
        assert_eq!(a.fights().len(), 1, "trash fica de fora");
        assert_eq!(a.fights()[0].difficulty_id, 16);
        a.begin_fight(0, 2).unwrap();
        a.push_events(&[
            json!({ "timestamp": 10_000, "type": "combatantinfo", "sourceID": 5, "specID": 63, "intellect": 3000, "gear": [], "talentTree": [] }),
            json!({ "timestamp": 11_000, "type": "cast", "sourceID": 5, "sourceIsFriendly": true, "targetID": 30, "targetIsFriendly": false, "abilityGameID": 133 }),
            json!({ "timestamp": 12_000, "type": "damage", "sourceID": 5, "sourceIsFriendly": true, "targetID": 30, "targetIsFriendly": false, "abilityGameID": 133,
                    "amount": 50_000, "hitType": 1, "resourceActor": 2, "hitPoints": 900_000, "maxHitPoints": 1_000_000, "x": 69157, "y": 1616 }),
            json!({ "timestamp": 13_000, "type": "damage", "sourceID": 7, "sourceIsFriendly": true, "targetID": 30, "targetIsFriendly": false, "abilityGameID": 1, "amount": 1_000 }),
            json!({ "timestamp": 20_000, "type": "damage", "sourceID": 30, "sourceIsFriendly": false, "targetID": 6, "targetIsFriendly": true, "abilityGameID": 1284034,
                    "amount": 75_000, "overkill": 5_000, "absorbed": 2_000, "resourceActor": 2, "hitPoints": 0, "maxHitPoints": 75_000, "x": 100, "y": 200 }),
            json!({ "timestamp": 20_010, "type": "death", "sourceID": 30, "targetID": 6, "targetIsFriendly": true, "abilityGameID": 1284034 }),
        ]);
        let r = a.finish();
        assert_eq!(r.pulls.len(), 1);
        let p = &r.pulls[0];
        assert_eq!((p.encounter_id, p.difficulty_id, p.success), (3470, 16, false));
        assert_eq!(p.start_local, "9/29/2026 22:00:10.000-3");
        let mage = p.players.iter().find(|x| x.name == "Fulano-Azralon-US").expect("mage");
        assert_eq!(mage.damage_done, 51_000, "pet conta para o dono");
        assert_eq!(mage.spec_id, Some(63));
        let priest = p.players.iter().find(|x| x.name == "Ciclano-BurningLegion-US").expect("priest");
        assert_eq!(priest.damage_taken, 82_000);
        assert_eq!(p.deaths.len(), 1);
        let kb = p.deaths[0].killing_blow.as_ref().expect("golpe final");
        assert_eq!((kb.spell_id, kb.overkill), (1_284_034, 5_000));
        assert_eq!(p.bosses[0].hp_pct, Some(90.0));
    }

    /// O escudo de um inimigo segurou parte de um golpe e outros inteiros: tudo conta como dano, com o crítico.
    #[test]
    fn damage_into_an_enemy_shield_counts() {
        let mut a = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
        a.begin_fight(0, 2).unwrap();
        let hit = |t: i64, source: i64, target: i64, spell: i64, amount: i64, absorbed: i64, kind: i64| {
            json!({ "timestamp": t, "type": "damage", "sourceID": source, "sourceIsFriendly": source != 30, "targetID": target, "targetIsFriendly": target != 30, "abilityGameID": spell, "amount": amount, "absorbed": absorbed, "hitType": kind })
        };
        // pelo mesmo corte de campos do download
        a.push_events(&slim_events(vec![
            json!({ "timestamp": 10_000, "type": "combatantinfo", "sourceID": 5, "specID": 63, "gear": [], "talentTree": [] }),
            hit(12_000, 5, 30, 133, 600, 400, 1),
            hit(13_000, 5, 30, 133, 0, 2_000, 2),
            hit(14_000, 7, 30, 1, 0, 50, 1), // pet, corpo a corpo
            hit(15_000, 5, 30, 133, 0, 0, 1), // imune
            hit(16_000, 30, 6, 1284034, 0, 700, 1), // no player: segue fora
        ]));
        let p = &a.finish().pulls[0];
        let mage = p.players.iter().find(|x| x.name == "Fulano-Azralon-US").expect("mage");
        assert_eq!(mage.damage_done, 3_050);
        let fireball = mage.damage_by_spell.iter().find(|s| s.spell_id == 133).expect("Fireball");
        assert_eq!((fireball.amount, fireball.hits, fireball.crits, fireball.crit_amount), (3_000, 2, 1, 2_000));
        assert_eq!(mage.damage_by_target.iter().map(|d| d.per_sec.iter().sum::<i64>()).sum::<i64>(), 3_050);
        assert_eq!(p.players.iter().map(|x| x.damage_taken).sum::<i64>(), 0);
    }

    #[test]
    fn replays_a_fight_and_remembers_where_it_came_from() {
        let events = [
            json!({ "timestamp": 12_000, "type": "damage", "sourceID": 5, "sourceIsFriendly": true, "targetID": 30, "targetIsFriendly": false, "abilityGameID": 133,
                    "amount": 50_000, "hitType": 1, "resourceActor": 1, "hitPoints": 90_000, "maxHitPoints": 100_000, "x": 69157, "y": 1616 }),
            json!({ "timestamp": 20_000, "type": "damage", "sourceID": 30, "sourceIsFriendly": false, "targetID": 6, "targetIsFriendly": true, "abilityGameID": 1284034,
                    "amount": 75_000, "overkill": 5_000, "resourceActor": 2, "hitPoints": 0, "maxHitPoints": 75_000, "x": 100, "y": 200 }),
            json!({ "timestamp": 20_010, "type": "death", "sourceID": 30, "targetID": 6, "targetIsFriendly": true, "abilityGameID": 1284034 }),
        ];
        // a análise guarda de onde veio cada pull (report e fight), sem o replay
        let mut a = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
        a.begin_fight(0, 2).unwrap();
        a.push_events(&events);
        let p = &a.finish().pulls[0];
        assert_eq!((p.log_file.as_deref(), p.log_offset), (Some("wcl:abcd1234"), Some(2)));
        assert!(p.fight.is_none());

        // o replay relê só aquele fight, com o replay completo
        let mut r = WclAnalyzer::single(&report(), RuleBook::embedded(), 4, -3.0).unwrap();
        r.begin_replay(0, 2).unwrap();
        r.push_events(&events);
        let p = r.replay().expect("pull");
        let fight = p.fight.as_ref().expect("replay");
        assert!(fight.players.len() >= 2);
        assert_eq!(p.deaths.len(), 1);
        assert_eq!(p.log_offset, Some(2));
    }

    #[test]
    fn wcl_feign_death_is_not_a_real_death_in_analysis_or_replay() {
        let events = slim_events(vec![
            json!({ "timestamp": 77_059, "type": "death", "targetID": 6, "feign": true, "abilityGameID": 0 }),
            json!({ "timestamp": 77_752, "type": "cast", "sourceID": 6, "targetID": 30, "abilityGameID": 212431,
                "resourceActor": 1, "hitPoints": 964912, "maxHitPoints": 975304, "x": -835, "y": 113898 }),
            json!({ "timestamp": 90_000, "type": "death", "targetID": 6, "feign": false, "abilityGameID": 0 }),
        ]);
        assert_eq!(events[0]["feign"], true);
        for replay in [false, true] {
            let mut analyzer = WclAnalyzer::single(&report(), RuleBook::embedded(), 0, -3.0).unwrap();
            if replay {
                analyzer.begin_replay(0, 2).unwrap();
            } else {
                analyzer.begin_fight(0, 2).unwrap();
            }
            analyzer.push_events(&events);
            let pull = if replay { analyzer.replay().expect("pull") } else { analyzer.finish().pulls.remove(0) };
            assert_eq!(pull.deaths.iter().map(|death| death.t).collect::<Vec<_>>(), vec![80_000]);
            if let Some(fight) = pull.fight {
                let player = fight.players.iter().position(|guid| guid == "Player-0-000000DE").unwrap();
                assert!(!fight.hp[player].iter().any(|&(t, hp)| t < 80_000 && hp == 0));
                assert!(!fight.events.iter().any(|event| event.1 == crate::fight::EV_RESURRECT));
            }
        }
    }

    #[test]
    fn shaman_reincarnation_brings_the_player_back_in_the_replay() {
        // o log mostra só a morte e, ~8s depois, o cast de Reincarnation do próprio xamã
        let events = slim_events(vec![
            json!({ "timestamp": 20_000, "type": "death", "targetID": 6 }),
            json!({ "timestamp": 28_000, "type": "cast", "sourceID": 6, "targetID": -1, "abilityGameID": 21169 }),
        ]);
        let mut analyzer = WclAnalyzer::single(&report(), RuleBook::embedded(), 4, -3.0).unwrap();
        analyzer.begin_replay(0, 2).unwrap();
        analyzer.push_events(&events);
        let pull = analyzer.replay().expect("pull");
        let fight = pull.fight.as_ref().expect("replay");
        let shaman = fight.players.iter().position(|guid| guid == "Player-0-000000DE").expect("shaman");
        let event = fight.events.iter().find(|event| event.1 == crate::fight::EV_RESURRECT).expect("reincarnation");
        assert_eq!((event.0, event.2, event.3, event.5), (18_000, shaman as u16, 21169, crate::fight::NO_UNIT));
        // uma linha só no quadro de eventos (sem o cast repetido)
        assert!(!fight.events.iter().any(|event| event.1 == crate::fight::EV_CAST && event.3 == 21169));
    }

    #[test]
    fn imported_battle_resurrection_survives_slimming_and_reaches_replay() {
        let events = slim_events(vec![
            json!({ "timestamp": 20_000, "type": "death", "targetID": 6 }),
            json!({ "timestamp": 25_000, "type": "resurrect", "sourceID": 5, "targetID": 6, "abilityGameID": 20484 }),
            json!({ "timestamp": 40_000, "type": "death", "targetID": 6 }),
        ]);
        assert_eq!(events.len(), 3);
        let mut analyzer = WclAnalyzer::single(&report(), RuleBook::embedded(), 4, -3.0).unwrap();
        analyzer.begin_replay(0, 2).unwrap();
        analyzer.push_events(&events);
        let pull = analyzer.replay().expect("pull");
        let fight = pull.fight.as_ref().expect("replay");
        let revived = fight.players.iter().position(|guid| guid == "Player-0-000000DE").expect("revived player");
        let event = fight.events.iter().find(|event| event.1 == crate::fight::EV_RESURRECT).expect("resurrection");
        assert_eq!((event.0, event.2, event.3), (15_000, revived as u16, 20484));
        assert_eq!(fight.sources[event.5 as usize], "Fulano-Azralon-US");
        assert_eq!(pull.deaths.iter().map(|death| death.t).collect::<Vec<_>>(), vec![10_000, 30_000]);
    }

    #[test]
    fn slim_keeps_only_what_the_engine_reads() {
        let v = slim_events(vec![
            serde_json::json!({ "type": "refreshbuff", "timestamp": 1 }),
            serde_json::json!({ "type": "damage", "timestamp": 2, "amount": 5, "classResources": [1], "fight": 3 }),
            serde_json::json!({ "type": "combatantinfo", "timestamp": 3, "gear": [] }),
        ]);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0], serde_json::json!({ "type": "damage", "timestamp": 2, "amount": 5 }));
        assert!(v[1].get("gear").is_some(), "combatantinfo fica inteiro");
    }

    #[test]
    fn slices_cover_the_fight_without_gaps() {
        assert_eq!(event_slices(1_000, 20_000), vec![(1_000, 20_000)], "fight curto: uma fatia");
        assert_eq!(event_slices(0, 70_000), vec![(0, 35_000), (35_000, 70_000)]);
        let s = event_slices(10_000, 474_003);
        assert_eq!(s.len(), EVENT_SLICES as usize);
        assert_eq!((s[0].0, s[s.len() - 1].1), (10_000, 474_003));
        assert!(s.windows(2).all(|w| w[0].1 == w[1].0));
        assert_eq!(event_slices(5, 5), vec![(5, 5)]);
    }

    #[test]
    fn filter_lists_every_skipped_type() {
        let f = events_filter();
        assert!(f.starts_with("type not in (\"refreshbuff\","));
        assert_eq!(f.matches('"').count(), SKIP_TYPES.len() * 2);
    }

    #[test]
    fn slice_page_drops_the_last_instant_only_before_the_last_slice() {
        let page = || vec![
            serde_json::json!({ "type": "damage", "timestamp": 99 }),
            serde_json::json!({ "type": "begincast", "timestamp": 99 }),
            serde_json::json!({ "type": "heal", "timestamp": 100 }),
        ];
        assert_eq!(slim_slice_page(page(), Some(100)).len(), 1, "o instante 100 vem na fatia seguinte");
        assert_eq!(slim_slice_page(page(), None).len(), 2);
    }
}

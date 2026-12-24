//! Os pulls que a análise de um log vai trazer, só pelas linhas `ENCOUNTER_*`: na importação do
//! Warcraft Logs dá para saber o que falta baixar antes de a análise do log terminar.

use crate::analysis::MIN_PULL_MS;
use crate::timestamp::parse_timestamp;
use crate::tokenizer::{split_fields, split_timestamp};
use std::io::{self, BufRead};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalPull {
    pub encounter_id: u32,
    pub start_ms: i64,
    /// `false`: sem `ENCOUNTER_END` (o jogo caiu, log ao vivo); se conta ou não, só a análise sabe
    pub sure: bool,
}

/// Segue `analyze_reader`: um pull vai do `ENCOUNTER_START` ao `ENCOUNTER_END` e conta se foi kill ou
/// durou `MIN_PULL_MS` pelos horários das linhas (o `peek` usa a duração escrita no `ENCOUNTER_END`).
pub fn local_pulls<R: BufRead>(mut reader: R) -> io::Result<Vec<LocalPull>> {
    let year = crate::current_year();
    let mut out = Vec::new();
    let mut current: Option<LocalPull> = None;
    let mut buf = Vec::with_capacity(4096);
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf)? == 0 {
            break;
        }
        // o evento vem logo depois do timestamp (~30 bytes)
        if !buf[..buf.len().min(64)].windows(10).any(|w| w == b"ENCOUNTER_") {
            continue;
        }
        let line = String::from_utf8_lossy(&buf);
        let Some((ts, rest)) = split_timestamp(&line) else { continue };
        let Some(t) = parse_timestamp(ts, year) else { continue };
        let mut f = Vec::new();
        split_fields(rest, &mut f);
        if rest.starts_with("ENCOUNTER_START") {
            out.extend(current.take());
            current = Some(LocalPull { encounter_id: f.get(1).and_then(|v| v.parse().ok()).unwrap_or(0), start_ms: t, sure: false });
        } else if f[0] == "ENCOUNTER_END" {
            if let Some(p) = current.take() {
                if f.get(5) == Some(&"1") || (t - p.start_ms).max(1) >= MIN_PULL_MS {
                    out.push(LocalPull { sure: true, ..p });
                }
            }
        }
    }
    out.extend(current);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "\
9/28/2026 20:41:29.000-3  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1
9/28/2026 20:50:00.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,180000
9/28/2026 21:00:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004
9/28/2026 21:03:00.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,180000
9/28/2026 21:05:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004
9/28/2026 21:05:10.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,10000
9/28/2026 21:06:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004
9/28/2026 21:06:30.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,29990
9/28/2026 21:07:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004
9/28/2026 21:07:29.999-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,0,30010
9/28/2026 21:08:00.000-3  ENCOUNTER_START,3421,\"The Twin Fangs\",16,20,3004
9/28/2026 21:08:05.000-3  ENCOUNTER_END,3421,\"The Twin Fangs\",16,20,1,5000
9/28/2026 21:10:00.000-3  ENCOUNTER_START,3429,\"The Coiled Altar\",16,20,3004
9/28/2026 21:20:00.000-3  ENCOUNTER_START,3429,\"The Coiled Altar\",16,20,3004
9/28/2026 21:21:00.000-3  ENCOUNTER_END,3429,\"The Coiled Altar\",16,20,0,60000
9/28/2026 21:30:00.000-3  ENCOUNTER_START,3429,\"The Coiled Altar\",16,20,3004
";

    /// Os `sure` são os pulls que a análise traz; os outros podem ou não estar nela.
    #[test]
    fn agrees_with_the_analysis() {
        let mut got = local_pulls(LOG.as_bytes()).unwrap();
        let report = crate::analyze_reader(io::Cursor::new(LOG), LOG.len() as u64, &crate::rules::RuleBook::embedded(), 4, |_, _| {}).unwrap();
        let analysed: Vec<_> = report.pulls.iter().map(|p| (p.encounter_id, p.start_ms)).collect();
        let sure: Vec<_> = got.iter().filter(|p| p.sure).map(|p| (p.encounter_id, p.start_ms)).collect();
        assert_eq!(sure.len(), 4, "wipe de 3 min, 30,0 s pelos horários, kill de 5 s e o do Coiled");
        assert!(sure.iter().all(|p| analysed.contains(p)));
        assert!(analysed.iter().all(|p| got.iter().any(|g| (g.encounter_id, g.start_ms) == *p)));
        got.retain(|p| !p.sure);
        assert_eq!(got.len(), 2, "sem ENCOUNTER_END: um cortado pelo START seguinte, outro no fim do arquivo");

        // o peek não serve para isto: aceita e recusa outros pulls perto dos 30 s
        let peek = crate::peek::peek_reader(LOG.as_bytes()).unwrap();
        let peeked: Vec<_> = peek.encounters.iter().flat_map(|e| e.starts.iter().map(|s| (e.encounter_id, *s))).collect();
        assert!(peeked.iter().any(|p| !analysed.contains(p)) && sure.iter().any(|p| !peeked.contains(p)));
    }
}

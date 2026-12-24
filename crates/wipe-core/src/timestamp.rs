//! Timestamps do combat log.
//!
//! Formato atual: `9/28/2026 21:03:11.1234-3` (data, hora local, fração, offset em horas do UTC).
//! Logs antigos não têm ano nem offset: `9/28 21:03:11.123`.

/// Converte para milissegundos desde a epoch Unix, em UTC quando há offset.
/// Sem offset, o valor é o horário local tratado como UTC (serve para tempos relativos).
pub fn parse_timestamp(ts: &str, default_year: i32) -> Option<i64> {
    if let Some(t) = parse_current(ts.as_bytes()) {
        return Some(t);
    }
    let (date, time) = ts.trim().split_once(' ')?;

    let mut dp = date.split('/');
    let month: u32 = dp.next()?.parse().ok()?;
    let day: u32 = dp.next()?.parse().ok()?;
    let year: i32 = match dp.next() {
        Some(y) => y.parse().ok()?,
        None => default_year,
    };

    let (clock, tz_hours) = split_tz(time);
    let mut tp = clock.split(':');
    let h: i64 = tp.next()?.parse().ok()?;
    let m: i64 = tp.next()?.parse().ok()?;
    let sec = tp.next()?;
    let (s, frac) = sec.split_once('.').unwrap_or((sec, "0"));
    let s: i64 = s.parse().ok()?;
    let ms = frac_to_ms(frac)?;

    let days = days_from_civil(year, month, day);
    let local_ms = (((days * 24 + h) * 60 + m) * 60 + s) * 1000 + ms;
    Some(local_ms - (tz_hours * 3_600_000.0) as i64)
}

/// `split_timestamp` e `parse_timestamp` de linhas seguidas. Quase sempre só os segundos mudam de uma
/// para a outra: se todo o resto é igual ao da última linha lida por inteiro, a conta é só a deles.
pub(crate) struct Clock {
    default_year: i32,
    /// os 32 primeiros bytes esperados (zeros nos dígitos que mudam), quais importam e, em cada um,
    /// quanto somar para o bit alto acusar a diferença
    want: [u64; 4],
    care: [u64; 4],
    slack: [u64; 4],
    /// onde o timestamp acaba e onde os segundos começam
    end: usize,
    sec: usize,
    /// o instante com os segundos zerados
    minute: i64,
}

const HIGH: u64 = 0x8080_8080_8080_8080;

fn words(b: &[u8; 32]) -> [u64; 4] {
    std::array::from_fn(|k| u64::from_le_bytes(std::array::from_fn(|i| b[k * 8 + i])))
}

impl Clock {
    pub fn new(default_year: i32) -> Self {
        // `slack` com o bit alto: nenhuma linha passa antes da primeira
        Clock { default_year, want: [0; 4], care: [0; 4], slack: [HIGH; 4], end: 0, sec: 0, minute: 0 }
    }

    /// Timestamp, resto da linha e instante; `None` se não há separador ou o timestamp não é um.
    #[inline]
    pub fn split<'a>(&mut self, line: &'a str) -> Option<(&'a str, &'a str, i64)> {
        let line = crate::tokenizer::trim_end(line);
        if let Some(head) = line.as_bytes().first_chunk::<32>() {
            let now = words(head);
            let mut diff = 0u64;
            for (k, n) in now.iter().enumerate() {
                // 0 nos bytes iguais, 0 a 9 nos dígitos
                let x = (n ^ self.want[k]) & self.care[k];
                diff |= x | x.wrapping_add(self.slack[k]);
            }
            if diff & HIGH == 0 {
                return Some((&line[..self.end], &line[self.end + 2..], self.minute + self.ms(head)));
            }
        }
        self.learn(line)
    }

    /// `SS.fff` a partir de `sec`, em ms.
    #[inline]
    fn ms(&self, head: &[u8; 32]) -> i64 {
        [(0, 10_000), (1, 1_000), (3, 100), (4, 10), (5, 1)].iter().map(|&(i, v)| i64::from(head[(self.sec + i) & 31] & 15) * v).sum()
    }

    #[inline(never)]
    fn learn<'a>(&mut self, line: &'a str) -> Option<(&'a str, &'a str, i64)> {
        let (ts, rest) = crate::tokenizer::split_timestamp(line)?;
        let t = parse_timestamp(ts, self.default_year)?;
        self.slack = [HIGH; 4];
        let b = ts.as_bytes();
        // só o formato atual, com o separador de dois espaços e tudo nos 32 primeiros bytes
        let (Some(_), Some(colon), Some(head)) = (parse_current(b), ts.rfind(':'), line.as_bytes().first_chunk::<32>()) else {
            return Some((ts, rest, t));
        };
        let sec = colon + 1;
        let run = |from: usize| b.iter().skip(from).take_while(|c| c.is_ascii_digit()).count();
        if run(sec) != 2 || b.len() + 2 > head.len() || head[b.len()] != b' ' {
            return Some((ts, rest, t));
        }
        let fraction = sec + 3..sec + 3 + run(sec + 3);
        let (mut want, mut care, mut slack) = (*head, [0u8; 32], [0u8; 32]);
        for i in 0..b.len() + 2 {
            care[i] = 0xFF;
            slack[i] = 0x7F;
            if i == sec || i == sec + 1 || fraction.contains(&i) {
                want[i] = b'0';
                slack[i] = 0x7F - 9;
            }
        }
        (self.want, self.care, self.slack) = (words(&want), words(&care), words(&slack));
        (self.end, self.sec) = (b.len(), sec);
        self.minute = t - self.ms(head);
        Some((ts, rest, t))
    }
}

/// Offset em horas a partir do timestamp (0 se ausente).
pub fn tz_offset_hours(ts: &str) -> f64 {
    ts.trim().split_once(' ').map(|(_, t)| split_tz(t).1).unwrap_or(0.0)
}

/// De 1 a `max` dígitos ASCII no começo de `b`: o valor e o resto.
fn digits(b: &[u8], max: usize) -> Option<(i64, &[u8])> {
    let n = b.iter().take(max).take_while(|c| c.is_ascii_digit()).count();
    (n > 0).then(|| (b[..n].iter().fold(0i64, |v, &c| v * 10 + i64::from(c - b'0')), &b[n..]))
}

/// Só o formato atual, com offset em horas inteiras; o resto fica com o caminho geral.
fn parse_current(b: &[u8]) -> Option<i64> {
    let (month, b) = digits(b, 2)?;
    let (day, b) = digits(b.strip_prefix(b"/")?, 2)?;
    let (year, b) = digits(b.strip_prefix(b"/")?, 4)?;
    let (h, b) = digits(b.strip_prefix(b" ")?, 2)?;
    let (m, b) = digits(b.strip_prefix(b":")?, 2)?;
    let (s, b) = digits(b.strip_prefix(b":")?, 2)?;
    let b = b.strip_prefix(b".")?;
    let n = b.iter().take_while(|c| c.is_ascii_digit()).count();
    if n < 3 {
        return None;
    }
    let (ms, _) = digits(b, 3)?;
    let tz = match &b[n..] {
        [] => 0,
        [sign @ (b'+' | b'-'), hours @ ..] => {
            let (hours, rest) = digits(hours, 2)?;
            if !rest.is_empty() {
                return None;
            }
            if *sign == b'-' { -hours } else { hours }
        }
        _ => return None,
    };
    let days = days_from_civil(year as i32, month as u32, day as u32);
    Some((((days * 24 + h) * 60 + m) * 60 + s) * 1000 + ms - tz * 3_600_000)
}

fn split_tz(time: &str) -> (&str, f64) {
    match time.rfind(['+', '-']) {
        Some(i) => (&time[..i], time[i..].parse().unwrap_or(0.0)),
        None => (time, 0.0),
    }
}

fn frac_to_ms(frac: &str) -> Option<i64> {
    let digits: String = frac.chars().chain("000".chars()).take(3).collect();
    digits.parse().ok()
}

/// Data das regras em UTC, `2026-10-13` ou `2026-10-13T15:00`, em epoch ms.
pub fn parse_utc(s: &str) -> Option<i64> {
    let s = s.trim().trim_end_matches('Z');
    let (date, time) = s.split_once('T').unwrap_or((s, "00:00"));
    let mut dp = date.split('-');
    let (y, m, d): (i32, u32, u32) = (dp.next()?.parse().ok()?, dp.next()?.parse().ok()?, dp.next()?.parse().ok()?);
    let (h, rest) = time.split_once(':')?;
    // segundos opcionais (`15:00:00`)
    let (min, sec) = rest.split_once(':').unwrap_or((rest, "0"));
    let (h, min, sec): (i64, i64, i64) = (h.parse().ok()?, min.parse().ok()?, sec.parse().ok()?);
    if dp.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) || h > 23 || min > 59 || sec > 59 {
        return None;
    }
    Some((((days_from_civil(y, m, d) * 24 + h) * 60 + min) * 60 + sec) * 1000)
}

/// Dias desde 1970-01-01 (algoritmo de Howard Hinnant).
fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = (if m <= 2 { y - 1 } else { y }) as i64;
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let m = m as i64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Epoch (ms, UTC) no formato do log, no fuso dado: `9/29/2026 21:05:53.413-3`.
pub fn format_timestamp(epoch_ms: i64, tz_hours: f64) -> String {
    let local = epoch_ms + (tz_hours * 3_600_000.0) as i64;
    let (days, ms_of_day) = (local.div_euclid(86_400_000), local.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    let (h, min, s, ms) = (ms_of_day / 3_600_000, ms_of_day / 60_000 % 60, ms_of_day / 1000 % 60, ms_of_day % 1000);
    let tz = if tz_hours.fract() == 0.0 { format!("{:+}", tz_hours as i64) } else { format!("{tz_hours:+}") };
    format!("{m}/{d}/{y} {h:02}:{min:02}:{s:02}.{ms:03}{tz}")
}

/// Inverso de `days_from_civil` (Howard Hinnant).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rule_dates_in_utc() {
        let day = parse_utc("2026-10-13").unwrap();
        assert_eq!(parse_utc("2026-10-13T15:00Z"), Some(day + 15 * 3_600_000));
        assert_eq!(parse_timestamp("10/13/2026 12:00:00.000-3", 2026), Some(day + 15 * 3_600_000));
        assert_eq!(parse_utc("2026-13-01"), None);
        assert_eq!(parse_utc("13/10/2026"), None);
    }

    #[test]
    fn parses_modern_format() {
        // 2026-09-28 21:03:11.123 no UTC-3 = 2026-09-29 00:03:11.123 UTC
        let t = parse_timestamp("9/28/2026 21:03:11.1234-3", 2000).unwrap();
        assert_eq!(t, 1_790_640_191_123);
        assert_eq!(tz_offset_hours("9/28/2026 21:03:11.1234-3"), -3.0);
        assert_eq!(format_timestamp(t, -3.0), "9/28/2026 21:03:11.123-3");
        assert_eq!(parse_timestamp(&format_timestamp(t, 5.5), 2000), Some(t));
    }

    #[test]
    fn parses_legacy_format() {
        let a = parse_timestamp("9/28 21:03:11.123", 2026).unwrap();
        let b = parse_timestamp("9/28 21:03:12.623", 2026).unwrap();
        assert_eq!(b - a, 1500);
    }

    fn general(ts: &str, default_year: i32) -> Option<i64> {
        let (date, time) = ts.trim().split_once(' ')?;
        let mut dp = date.split('/');
        let month: u32 = dp.next()?.parse().ok()?;
        let day: u32 = dp.next()?.parse().ok()?;
        let year: i32 = match dp.next() { Some(y) => y.parse().ok()?, None => default_year };
        let (clock, tz) = split_tz(time);
        let mut tp = clock.split(':');
        let h: i64 = tp.next()?.parse().ok()?;
        let m: i64 = tp.next()?.parse().ok()?;
        let sec = tp.next()?;
        let (s, frac) = sec.split_once('.').unwrap_or((sec, "0"));
        let s: i64 = s.parse().ok()?;
        let ms = frac_to_ms(frac)?;
        let days = days_from_civil(year, month, day);
        Some((((days * 24 + h) * 60 + m) * 60 + s) * 1000 + ms - (tz * 3_600_000.0) as i64)
    }

    #[test]
    fn fast_path_equals_general_path() {
        let dates = ["9/28/2026", "09/28/2026", "12/31/2026", "1/1/2027", "2/29/2028", "0/0/0", "13/45/9999", "9/28/26", "9/28/02026", "009/28/2026", "+9/28/2026", "9/28", "9/28/2026/5", "9//2026", ""];
        let clocks = ["21:03:11", "1:2:3", "23:59:59", "00:00:00", "99:99:99", "021:03:11", "21:03", "21:03:11:12", "21:+3:11", ""];
        let fracs = ["", ".", ".1", ".12", ".123", ".1234", ".123456789", ".12a", ".é23", ".+12"];
        let zones = ["", "-3", "+5.5", "-3.5", "+05:30", "-", "+", "--3", "+-3", "-03", "+10", "+99", "+100", "-3-4", "e-3", " ", "\t"];
        for d in dates { for c in clocks { for f in fracs { for z in zones { for lead in ["", " "] {
            let ts = format!("{lead}{d} {c}{f}{z}");
            assert_eq!(parse_timestamp(&ts, 2024), general(&ts, 2024), "{ts:?}");
        }}}}}
    }
}

#[cfg(test)]
mod clock {
    use super::*;
    use crate::tokenizer::{line_text, recycle, split_timestamp};

    /// sorteio fixo (xorshift)
    fn dice(mut x: u64) -> impl FnMut(usize) -> usize {
        move |n| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 33) as usize % n
        }
    }

    fn slow(line: &str, year: i32) -> Option<(&str, &str, i64)> {
        let (ts, rest) = split_timestamp(line)?;
        Some((ts, rest, parse_timestamp(ts, year)?))
    }

    #[test]
    fn igual_a_ler_cada_linha_sozinha() {
        let mut n = dice(0x1234_5678_9ABC_DEF1);
        let stamps = ["9/28/2026 21:03:11.1234-3", "9/28/2026 21:03:59.999-3", "12/31/2026 23:59:59.9999+10", "12/31/2026 23:59:5.9999+10", "1/1/2027 0:00:00.123", "9/28 21:03:11.123", "9/28/2026 21:03:11.12-3", "9/28/2026 21:03:11.123-3.5", "9/28/2026 21:03:11.123+05:30", "9/28/2026 21:03:11.123456789-3", " 9/28/2026 21:03:11.123-3", "9/28/2026 21:03:11:12.345-3", "9/28/2026 21:03:11", "", "x"];
        let odd = ["0", "9", ":", "/", "-", "+", " ", ".", "\t", "a", "ç", "¹", "\u{0}", "@", "P", "p", "°", "±", "¹"];
        let (mut clock, mut year, mut good) = (Clock::new(2024), 2024, 0);
        let mut ts = stamps[0].to_string();
        for _ in 0..400_000 {
            match n(40) {
                0 => ts = stamps[n(stamps.len())].to_string(),
                1 => {
                    // um caractere trocado, posto ou tirado
                    let at = ts.char_indices().map(|c| c.0).nth(n(ts.chars().count().max(1))).unwrap_or(0);
                    let to = ts[at..].chars().next().map_or(at, |c| at + c.len_utf8());
                    match n(3) {
                        0 => ts.replace_range(at..to, odd[n(odd.len())]),
                        1 => ts.insert_str(at, odd[n(odd.len())]),
                        _ => ts.replace_range(at..to, ""),
                    }
                }
                2 => {
                    year = 2020 + n(9) as i32;
                    clock = Clock::new(year);
                }
                // outros dígitos no lugar dos que havia nos segundos (como de uma linha para a seguinte)
                _ => {
                    let from = ts.find('.').map_or(0, |i| i.saturating_sub(2));
                    ts = ts.char_indices().map(|(i, c)| if i >= from && c.is_ascii_digit() && n(2) == 0 { char::from(b'0' + n(10) as u8) } else { c }).collect();
                    if n(6) == 0 {
                        ts = stamps[0].replace("11.1234", &format!("{:02}.{:04}", n(60), n(10_000)));
                    }
                }
            }
            let line = format!("{ts}{}{}{}", ["  ", "  ", "  ", "  ", " ", "\t", "   "][n(7)], ["SPELL_DAMAGE,Player-1-A,\"Foo\",0x511", "SWING_DAMAGE,çé  x", "X", ""][n(4)], ["\r\n", "\n", "", "\r\r\n"][n(4)]);
            let want = slow(&line, year);
            good += usize::from(want.is_some());
            assert_eq!(clock.split(&line), want, "{line:?}");
        }
        assert!(good > 50_000, "{good}");
    }

    #[test]
    fn texto_e_vec_reaproveitados() {
        for b in [&b"abc\xffdef\n"[..], b"\xc3", b"", b"ok \xe6\xbc", "Ação\r\n".as_bytes()] {
            assert_eq!(line_text(b), String::from_utf8_lossy(b));
        }
        let mut f = Vec::with_capacity(64);
        f.push("a");
        let (at, f) = (f.as_ptr() as usize, recycle(f));
        assert!(f.is_empty() && f.capacity() == 64 && f.as_ptr() as usize == at);
    }
}

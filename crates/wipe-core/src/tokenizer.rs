//! Quebra uma linha do combat log em timestamp + campos.
//!
//! Formato: `M/D/YYYY HH:MM:SS.ffff-Z  EVENTO,campo,campo,...`
//! Campos podem vir entre aspas (nomes com vírgula) e o COMBATANT_INFO tem
//! listas aninhadas com `[...]` e `(...)` — vírgulas dentro delas não separam campos.

use std::borrow::Cow;

/// A linha como texto: o `from_utf8_lossy`, que olha byte a byte, só quando há byte inválido.
#[inline]
pub(crate) fn line_text(line: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(line) {
        Ok(s) => Cow::Borrowed(s),
        Err(_) => String::from_utf8_lossy(line),
    }
}

/// O Vec de campos vazio para a próxima linha, com a mesma memória.
#[inline]
pub(crate) fn recycle<'b>(mut f: Vec<&str>) -> Vec<&'b str> {
    f.clear();
    f.into_iter().map(|_| "").collect()
}

/// Separa timestamp e resto da linha. O separador é dois espaços (ou tab em alguns clientes).
pub fn split_timestamp(line: &str) -> Option<(&str, &str)> {
    let line = trim_end(line);
    if let Some(i) = line.as_bytes().windows(2).position(|w| w == b"  ") {
        return Some((&line[..i], &line[i + 2..]));
    }
    line.find('\t').map(|i| (&line[..i], &line[i + 1..]))
}

/// A linha sem os `\r` e `\n` do fim.
#[inline]
pub(crate) fn trim_end(line: &str) -> &str {
    let mut n = line.len();
    while n > 0 && matches!(line.as_bytes()[n - 1], b'\r' | b'\n') {
        n -= 1;
    }
    &line[..n]
}

/// Onde estão as vírgulas, as aspas e os colchetes/parênteses de 64 bytes: um bit por byte, na ordem.
#[cfg(target_arch = "x86_64")]
#[inline(always)]
fn marks(b: &[u8; 64]) -> (u64, u64, u64) {
    use std::arch::x86_64::{__m128i, _mm_and_si128, _mm_cmpeq_epi8, _mm_loadu_si128, _mm_movemask_epi8, _mm_or_si128, _mm_set1_epi8};
    let (mut comma, mut quote, mut nest) = (0u64, 0u64, 0u64);
    for k in 0..4 {
        // SAFETY: todo x86_64 tem SSE2, e as quatro leituras de 16 bytes cabem no bloco
        unsafe {
            let v = _mm_loadu_si128(b.as_ptr().add(k * 16).cast::<__m128i>());
            let is = |v, c: u8| _mm_cmpeq_epi8(v, _mm_set1_epi8(c as i8));
            let bits = |m| u64::from(_mm_movemask_epi8(m) as u32) << (k * 16);
            comma |= bits(is(v, b','));
            quote |= bits(is(v, b'"'));
            // `(` e `)` só diferem no bit 0
            let round = is(_mm_and_si128(v, _mm_set1_epi8(!1)), b'(');
            nest |= bits(_mm_or_si128(round, _mm_or_si128(is(v, b'['), is(v, b']'))));
        }
    }
    (comma, quote, nest)
}

/// O mesmo, oito bytes por vez (no navegador).
#[cfg(any(test, not(target_arch = "x86_64")))]
#[inline(always)]
fn marks_by_word(b: &[u8; 64]) -> (u64, u64, u64) {
    const LOW: u64 = 0x7F7F_7F7F_7F7F_7F7F;
    // bit alto de cada byte de `w` igual a `c`
    let is = |w: u64, c: u8| {
        let x = w ^ (u64::from(c) * 0x0101_0101_0101_0101);
        !(((x & LOW) + LOW) | x | LOW)
    };
    let (mut comma, mut quote, mut nest) = (0u64, 0u64, 0u64);
    for (k, w) in b.as_chunks::<8>().0.iter().enumerate() {
        let w = u64::from_le_bytes([w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7]]);
        // os oito bits altos viram um byte
        let bits = |m: u64| ((m >> 7).wrapping_mul(0x0102_0408_1020_4080) >> 56) << (k * 8);
        comma |= bits(is(w, b','));
        quote |= bits(is(w, b'"'));
        nest |= bits(is(w & !0x0101_0101_0101_0101, b'(') | is(w, b'[') | is(w, b']'));
    }
    (comma, quote, nest)
}
#[cfg(not(target_arch = "x86_64"))]
use marks_by_word as marks;

/// Divide os campos de uma linha (sem o timestamp) respeitando aspas e colchetes/parênteses.
pub fn split_fields<'a>(s: &'a str, out: &mut Vec<&'a str>) {
    split_with(s, out, usize::MAX, marks);
}

/// Só os `n` primeiros campos de `split_fields`.
pub(crate) fn split_first<'a>(s: &'a str, out: &mut Vec<&'a str>, n: usize) {
    split_with(s, out, n, marks);
}

/// Olha 64 bytes por vez e só para onde um campo pode acabar.
#[inline(always)]
fn split_with<'a>(s: &'a str, out: &mut Vec<&'a str>, max: usize, marks: impl Fn(&[u8; 64]) -> (u64, u64, u64)) {
    out.clear();
    let bytes = s.as_bytes();
    let (mut depth, mut start, mut base) = (0i32, 0usize, 0usize);
    // todos os bits ligados quando o bloco começa dentro de aspas
    let mut quoted = 0u64;
    let mut pad = [0u8; 64];
    while base < bytes.len() {
        let rest = &bytes[base..];
        let block = match rest.first_chunk::<64>() {
            Some(b) => b,
            None => {
                pad[..rest.len()].copy_from_slice(rest);
                &pad
            }
        };
        let (comma, quote, nest) = marks(block);
        let mut inside = quoted;
        if quote != 0 {
            // cada bit: quantas aspas até ali, par ou ímpar
            let mut odd = quote;
            for k in [1, 2, 4, 8, 16, 32] {
                odd ^= odd << k;
            }
            inside ^= odd;
            quoted = ((inside as i64) >> 63) as u64;
        }
        let (mut m, nest) = (comma & !inside, nest & !inside);
        if nest == 0 && depth == 0 {
            while m != 0 {
                let i = base + m.trailing_zeros() as usize;
                m &= m - 1;
                out.push(unquote(&s[start..i]));
                start = i + 1;
                if out.len() == max {
                    return;
                }
            }
        } else {
            m |= nest;
            while m != 0 {
                let k = m.trailing_zeros() as usize;
                m &= m - 1;
                match block[k] {
                    b',' if depth == 0 => {
                        out.push(unquote(&s[start..base + k]));
                        start = base + k + 1;
                        if out.len() == max {
                            return;
                        }
                    }
                    b',' => {}
                    b'[' | b'(' => depth += 1,
                    _ => depth -= 1,
                }
            }
        }
        base += 64;
    }
    out.push(unquote(&s[start..]));
}

#[inline(always)]
fn unquote(f: &str) -> &str {
    let b = f.as_bytes();
    if b.len() >= 2 && b[0] == b'"' && b[b.len() - 1] == b'"' {
        &f[1..f.len() - 1]
    } else {
        f
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_quoted_and_nested() {
        let (ts, rest) =
            split_timestamp("9/28/2026 21:03:11.1234-3  SPELL_DAMAGE,Player-1-A,\"Foo, Bar\",0x511\r\n").unwrap();
        assert_eq!(ts, "9/28/2026 21:03:11.1234-3");
        let mut f = Vec::new();
        split_fields(rest, &mut f);
        assert_eq!(f, vec!["SPELL_DAMAGE", "Player-1-A", "Foo, Bar", "0x511"]);

        split_fields("COMBATANT_INFO,Player-1-A,1,[(1,2,3),(4,5)],(0,0),[x]", &mut f);
        assert_eq!(f, vec!["COMBATANT_INFO", "Player-1-A", "1", "[(1,2,3),(4,5)]", "(0,0)", "[x]"]);
    }
}

#[cfg(test)]
mod same_as_before {
    use super::*;

    /// sorteio fixo (xorshift)
    fn dice(mut x: u64) -> impl FnMut(usize) -> usize {
        move |n| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 33) as usize % n
        }
    }

    fn slow_unquote(f: &str) -> &str {
        f.strip_prefix('"').and_then(|x| x.strip_suffix('"')).unwrap_or(f)
    }

    fn slow_fields(s: &str) -> Vec<&str> {
        let (mut out, mut depth, mut in_quotes, mut start) = (Vec::new(), 0i32, false, 0usize);
        for (i, &b) in s.as_bytes().iter().enumerate() {
            match b {
                b'"' => in_quotes = !in_quotes,
                b'[' | b'(' if !in_quotes => depth += 1,
                b']' | b')' if !in_quotes => depth -= 1,
                b',' if !in_quotes && depth == 0 => {
                    out.push(slow_unquote(&s[start..i]));
                    start = i + 1;
                }
                _ => {}
            }
        }
        out.push(slow_unquote(&s[start..]));
        out
    }

    fn slow_split(line: &str) -> Option<(&str, &str)> {
        let line = line.trim_end_matches(['\r', '\n']);
        if let Some(i) = line.find("  ") {
            return Some((&line[..i], &line[i + 2..]));
        }
        line.find('\t').map(|i| (&line[..i], &line[i + 1..]))
    }

    fn check(s: &str) {
        let want = slow_fields(s);
        let mut f = vec!["lixo"];
        split_fields(s, &mut f);
        assert_eq!(f, want, "{s:?}");
        split_with(s, &mut f, usize::MAX, marks_by_word);
        assert_eq!(f, want, "{s:?}");
        for n in [1, 2, 9, 40] {
            split_first(s, &mut f, n);
            assert_eq!(f, want[..want.len().min(n)], "{n} de {s:?}");
        }
        assert_eq!(split_timestamp(s), slow_split(s), "{s:?}");
    }

    #[test]
    fn campos_iguais_em_qualquer_texto() {
        // separadores, os vizinhos deles na tabela ASCII, o mesmo byte com o bit alto (dentro de letras) e texto
        let bits = [",", ",", ",", "\"", "(", ")", "[", "]", "Y", "_", "-", "+", "'", "*", "#", "!", ".", " ", " ", "\t", "\r", "\n", "0", "a", "ç", "é", "漢", "¬", "¢", "¨", "Û", "Ý", "\u{0}", "\u{1}", "\u{7f}", "nil", "Player-1-A", "0123456789012345678901234567890"];
        let mut n = dice(0x2545_F491_4F6C_DD1D);
        for round in 0..60_000 {
            let few = [1, 8, 60][round % 3];
            let mut s = String::new();
            for _ in 0..n(140) {
                let b = bits[n(bits.len())];
                if !"\"()[]".contains(b) || n(few) == 0 {
                    s.push_str(b);
                }
            }
            check(&s);
        }
        // cada byte ASCII em cada posição de dois blocos, com e sem aspas ou lista abertas antes
        for b in 0u8..128 {
            for at in 0..130 {
                for open in ["", "\"", "(", "]"] {
                    let mut s = "x".repeat(130);
                    s.replace_range(at..at + 1, &char::from(b).to_string());
                    check(&format!("{open}{s},fim,"));
                }
            }
        }
    }
}

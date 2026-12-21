//! Gravação segura dos arquivos do app: o conteúdo novo vai para um arquivo ao lado e só então toma
//! o lugar do antigo. App fechado ou PC desligado no meio da gravação deixa a versão de antes, nunca
//! um arquivo pela metade. Os JSON que não dá para refazer guardam também a versão anterior (`.bak`).

use serde::de::{DeserializeOwned, IgnoredAny};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

/// Tentativas quando outro programa (antivírus, backup) segura o arquivo por um instante.
const TRIES: u32 = 5;
const WAIT: Duration = Duration::from_millis(60);

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn bak(path: &Path) -> PathBuf {
    with_suffix(path, ".bak")
}

/// Repete enquanto o erro parece passageiro; "não existe" é resposta, não erro passageiro.
fn retry<T>(mut f: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut n = 0;
    loop {
        match f() {
            Err(e) if n + 1 < TRIES && e.kind() == ErrorKind::PermissionDenied => {
                n += 1;
                std::thread::sleep(WAIT);
            }
            r => return r,
        }
    }
}

/// Grava o arquivo inteiro ou não mexe no que estava lá.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static N: AtomicU32 = AtomicU32::new(0);
    let tmp = with_suffix(path, &format!(".{}-{}.tmp", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let done = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        retry(|| std::fs::rename(&tmp, path))
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// `write_atomic` guardando a versão anterior em `.bak` (só se ela estiver inteira: um arquivo
/// estragado não pode tomar o lugar de uma cópia boa).
pub fn write_json(path: &Path, json: &str) -> std::io::Result<()> {
    if let Ok(old) = std::fs::read(path) {
        if serde_json::from_slice::<IgnoredAny>(&old).is_ok() {
            let _ = write_atomic(&bak(path), &old);
        }
    }
    write_atomic(path, json.as_bytes())
}

/// Apaga o arquivo e a cópia dele: apagar de propósito não pode voltar pelo `.bak`.
pub fn remove_json(path: &Path) -> std::io::Result<()> {
    let _ = std::fs::remove_file(bak(path));
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[derive(Debug, PartialEq)]
pub enum Loaded<T> {
    Missing,
    Good(T),
    /// o arquivo estava estragado (guardado em `.broken`) e voltou a versão anterior
    Restored(T),
    /// estragado e sem cópia que sirva; o conteúdo ficou em `.broken`
    Lost,
}

/// Lê um JSON do app. `Err` = existe mas não deu para ler agora: quem chamou não pode tratar como
/// vazio, senão a próxima gravação apaga o que havia.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> std::io::Result<Loaded<T>> {
    let bytes = match retry(|| std::fs::read(path)) {
        Ok(b) => b,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Loaded::Missing),
        Err(e) => return Err(e),
    };
    if let Ok(v) = serde_json::from_slice(&bytes) {
        return Ok(Loaded::Good(v));
    }
    retry(|| std::fs::rename(path, with_suffix(path, ".broken")))?;
    let Ok(old) = std::fs::read(bak(path)) else { return Ok(Loaded::Lost) };
    let Ok(v) = serde_json::from_slice(&old) else { return Ok(Loaded::Lost) };
    write_atomic(path, &old)?;
    Ok(Loaded::Restored(v))
}

#[cfg(test)]
pub(crate) fn test_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wipe-{name}-{}", std::process::id()));
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_the_file_and_leaves_no_leftovers() {
        let dir = test_dir("store-atomic");
        let p = dir.join("a.json");
        write_json(&p, "[1]").unwrap();
        write_json(&p, "[2]").unwrap();
        let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["a.json", "a.json.bak"]);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "[2]");
        assert_eq!(std::fs::read_to_string(bak(&p)).unwrap(), "[1]");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_cut_file_comes_back_from_the_copy_and_is_kept_aside() {
        let dir = test_dir("store-cut");
        let p = dir.join("a.json");
        assert_eq!(read_json::<Vec<u32>>(&p).unwrap(), Loaded::Missing);
        write_json(&p, "[1]").unwrap();
        write_json(&p, "[1,2]").unwrap();
        std::fs::write(&p, "[1,2").unwrap();
        assert_eq!(read_json::<Vec<u32>>(&p).unwrap(), Loaded::Restored(vec![1]));
        assert_eq!(read_json::<Vec<u32>>(&p).unwrap(), Loaded::Good(vec![1]));
        assert_eq!(std::fs::read_to_string(dir.join("a.json.broken")).unwrap(), "[1,2");
        // estragado de novo e gravado por cima: a cópia boa continua
        std::fs::write(&p, "").unwrap();
        write_json(&p, "[3]").unwrap();
        assert_eq!(std::fs::read_to_string(bak(&p)).unwrap(), "[1]");
        // apagar de propósito leva a cópia junto
        remove_json(&p).unwrap();
        remove_json(&p).unwrap();
        assert_eq!(read_json::<Vec<u32>>(&p).unwrap(), Loaded::Missing);
        assert!(!bak(&p).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn without_a_copy_the_broken_file_is_not_an_empty_one() {
        let dir = test_dir("store-lost");
        let p = dir.join("a.json");
        std::fs::write(&p, "\0\0\0").unwrap();
        assert_eq!(read_json::<Vec<u32>>(&p).unwrap(), Loaded::Lost);
        assert!(dir.join("a.json.broken").exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}

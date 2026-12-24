//! Ordem dos downloads de uma noite do Warcraft Logs: `WORKERS` threads sempre ocupadas, de fight em
//! fight, enquanto quem analisa recebe os fights inteiros e na ordem. Sem rede nem disco aqui (`load`
//! e `fetch` vêm de fora). O mesmo que src/web/wclPool.ts.

use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, MutexGuard};

/// Consultas ao mesmo tempo: a API atende umas 4 por token (ver `EVENT_SLICES`).
pub const WORKERS: usize = 4;
/// Páginas (10 mil eventos cada) baixadas e ainda não analisadas: pouco mais que o fight mais longo.
/// O fight que o analisador espera baixa sempre, mesmo além disso.
pub const MAX_PAGES: usize = 40;
/// Os fights depois do próximo só baixam enquanto esperam menos páginas que isto: cada uma ocupa uns 22 MB.
pub const LATER_PAGES: usize = 12;

pub struct Fight {
    /// início de cada fatia, em ordem
    pub starts: Vec<f64>,
    /// já está no disco: quantas páginas deve ocupar (0 = baixar)
    pub stored: usize,
}

pub enum Step<T> {
    /// chegou uma página do fight
    Page(usize),
    /// o próximo fight, inteiro e em ordem
    Ready { fight: usize, events: Vec<T>, stored: bool },
    /// houve um erro: este fight já tinha baixado inteiro, mas não vai ser analisado
    Unused { fight: usize, events: Vec<T> },
}

/// Uma fatia de um fight, ou o fight inteiro se vem do disco.
struct Task {
    fight: usize,
    slice: Option<usize>,
}

struct State<T> {
    next: usize,
    /// fight que o analisador espera
    head: usize,
    held: usize,
    /// páginas de cada fight em `held`
    pages: Vec<usize>,
    parts: Vec<Vec<Vec<T>>>,
    /// tarefas que faltam em cada fight
    left: Vec<usize>,
    from_disk: Vec<bool>,
    news: VecDeque<usize>,
    error: Option<String>,
    stop: bool,
}

struct Shared<T> {
    state: Mutex<State<T>>,
    changed: Condvar,
}

impl<T> Shared<T> {
    fn lock(&self) -> MutexGuard<'_, State<T>> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn wait<'a>(&self, s: MutexGuard<'a, State<T>>) -> MutexGuard<'a, State<T>> {
        self.changed.wait(s).unwrap_or_else(|e| e.into_inner())
    }
    /// Muda o estado e acorda quem espera.
    fn update<R>(&self, change: impl FnOnce(&mut State<T>) -> R) -> R {
        let r = change(&mut self.lock());
        self.changed.notify_all();
        r
    }
}

/// Ao sair (também num panic), ninguém fica esperando por esta thread.
struct StopOnPanic<'a, T>(&'a Shared<T>);

impl<T> Drop for StopOnPanic<'_, T> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.update(|s| s.stop = true);
        }
    }
}

/// Baixa (`fetch(fight, fatia, de)` = eventos e próxima página) ou lê do disco (`load`; `None` = não
/// deu, baixa) os fights e entrega em `on`, na thread de quem chama. No primeiro erro nenhuma
/// consulta nova sai, e é ele que volta.
pub fn run<T: Send>(
    fights: &[Fight],
    load: impl Fn(usize) -> Option<Vec<T>> + Sync,
    fetch: impl Fn(usize, usize, f64) -> Result<(Vec<T>, Option<f64>), String> + Sync,
    mut on: impl FnMut(Step<T>) -> Result<(), String>,
) -> Result<(), String> {
    let mut tasks = Vec::new();
    for (fight, f) in fights.iter().enumerate() {
        match f.stored {
            0 => tasks.extend((0..f.starts.len()).map(|i| Task { fight, slice: Some(i) })),
            _ => tasks.push(Task { fight, slice: None }),
        }
    }
    let shared = Shared {
        state: Mutex::new(State {
            next: 0,
            head: 0,
            held: 0,
            pages: vec![0; fights.len()],
            parts: fights.iter().map(|f| f.starts.iter().map(|_| Vec::new()).collect()).collect(),
            left: fights.iter().map(|f| if f.stored > 0 { 1 } else { f.starts.len() }).collect(),
            from_disk: vec![false; fights.len()],
            news: VecDeque::new(),
            error: None,
            stop: false,
        }),
        changed: Condvar::new(),
    };

    let result = std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(tasks.len()) {
            scope.spawn(|| {
                let _guard = StopOnPanic(&shared);
                while let Some(task) = take(&shared, &tasks, fights) {
                    if !work(&shared, task, fights, &load, &fetch) {
                        return;
                    }
                }
            });
        }
        let _guard = StopOnPanic(&shared);
        let result = deliver(&shared, &mut on);
        shared.update(|s| s.stop = true);
        result
    });
    if result.is_err() {
        // o que já desceu inteiro ainda serve para o cache: tentar de novo não gasta os pontos outra vez
        let mut s = shared.lock();
        for fight in s.head..fights.len() {
            if s.left[fight] == 0 && !s.from_disk[fight] {
                let events = join(&mut s, fight);
                let _ = on(Step::Unused { fight, events });
            }
        }
    }
    result
}

fn join<T>(s: &mut State<T>, fight: usize) -> Vec<T> {
    std::mem::take(&mut s.parts[fight]).into_iter().flatten().collect()
}

/// A próxima tarefa, quando couber na memória.
fn take<'a, T>(shared: &Shared<T>, tasks: &'a [Task], fights: &[Fight]) -> Option<&'a Task> {
    let mut s = shared.lock();
    loop {
        let task = tasks.get(s.next).filter(|_| !s.stop)?;
        let pages = if task.slice.is_none() { fights[task.fight].stored } else { 0 };
        let limit = if task.fight > s.head + 1 { LATER_PAGES } else { MAX_PAGES };
        if task.fight <= s.head || s.held + pages < limit {
            s.next += 1;
            s.held += pages;
            s.pages[task.fight] += pages;
            return Some(task);
        }
        s = shared.wait(s);
    }
}

/// `false` = parou (erro aqui ou em outra tarefa).
fn work<T>(
    shared: &Shared<T>,
    task: &Task,
    fights: &[Fight],
    load: &impl Fn(usize) -> Option<Vec<T>>,
    fetch: &impl Fn(usize, usize, f64) -> Result<(Vec<T>, Option<f64>), String>,
) -> bool {
    let fight = task.fight;
    let slices = match task.slice {
        Some(i) => i..i + 1,
        None => match load(fight) {
            Some(events) => {
                shared.update(|s| {
                    s.parts[fight] = vec![events];
                    s.from_disk[fight] = true;
                    s.left[fight] = 0;
                });
                return true;
            }
            None => 0..fights[fight].starts.len(),
        },
    };
    for slice in slices {
        let mut from = Some(fights[fight].starts[slice]);
        while let Some(at) = from {
            let mut s = shared.lock();
            while !s.stop && fight > s.head && s.held >= if fight > s.head + 1 { LATER_PAGES } else { MAX_PAGES } {
                s = shared.wait(s);
            }
            if s.stop {
                return false;
            }
            drop(s);
            match fetch(fight, slice, at) {
                Ok((events, next)) => {
                    from = next;
                    shared.update(|s| {
                        s.parts[fight][slice].extend(events);
                        s.held += 1;
                        s.pages[fight] += 1;
                        s.news.push_back(fight);
                    });
                }
                Err(e) => {
                    shared.update(|s| {
                        s.error.get_or_insert(e);
                        s.stop = true;
                    });
                    return false;
                }
            }
        }
    }
    shared.update(|s| s.left[fight] -= 1);
    true
}

/// Entrega as páginas e os fights na ordem até o fim ou o primeiro erro.
fn deliver<T>(shared: &Shared<T>, on: &mut impl FnMut(Step<T>) -> Result<(), String>) -> Result<(), String> {
    let mut s = shared.lock();
    loop {
        if let Some(e) = s.error.take() {
            return Err(e);
        }
        if let Some(fight) = s.news.pop_front() {
            drop(s);
            on(Step::Page(fight))?;
        } else if s.stop || s.head == s.left.len() {
            // `stop` sem erro: uma thread entrou em panic, e o `scope` repassa
            return Ok(());
        } else if s.left[s.head] == 0 {
            let (fight, stored) = (s.head, s.from_disk[s.head]);
            let events = join(&mut s, fight);
            s.head += 1;
            drop(s);
            shared.changed.notify_all();
            on(Step::Ready { fight, events, stored })?;
            shared.update(|s| s.held -= s.pages[fight]);
        } else {
            s = shared.wait(s);
            continue;
        }
        s = shared.lock();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::time::Duration;

    struct Random(u64);
    impl Random {
        fn below(&mut self, n: u64) -> u64 {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 33) % n
        }
    }

    type Event = (usize, i64, u32);
    /// Eventos (fight, instante, número) por fight, com instantes repetidos; fatias de 100 ms.
    struct Night {
        events: Vec<Vec<Event>>,
        slices: Vec<usize>,
        page: usize,
    }

    impl Night {
        fn random(r: &mut Random) -> Night {
            let n = 1 + r.below(12) as usize;
            let slices: Vec<usize> = (0..n).map(|_| 1 + r.below(4) as usize).collect();
            let events = (0..n)
                .map(|f| {
                    let mut at: Vec<i64> = Vec::new();
                    for slice in 0..slices[f] as i64 {
                        // fatia vazia às vezes; nas bordas, vários eventos no mesmo instante
                        for _ in 0..r.below(4) * r.below(9) {
                            at.push(slice * 100 + r.below(100) as i64);
                        }
                        at.extend(std::iter::repeat_n(slice * 100, r.below(4) as usize));
                    }
                    at.sort();
                    at.into_iter().enumerate().map(|(i, t)| (f, t, i as u32)).collect()
                })
                .collect();
            Night { events, slices, page: 1 + r.below(5) as usize }
        }
        fn fights(&self) -> Vec<Fight> {
            self.slices.iter().map(|n| Fight { starts: (0..*n).map(|i| i as f64 * 100.0).collect(), stored: 0 }).collect()
        }
        /// Como a API: o fim da fatia entra na resposta (e a borda sai aqui, como em
        /// `slim_slice_page`), e a página nunca corta um instante ao meio.
        fn fetch(&self, fight: usize, slice: usize, from: f64) -> (Vec<Event>, Option<f64>) {
            let end = (slice as i64 + 1) * 100;
            let last = slice + 1 == self.slices[fight];
            let rest: Vec<Event> = self.events[fight].iter().filter(|e| e.1 >= from as i64 && e.1 <= end).copied().collect();
            let next = rest.get(self.page).map(|e| e.1).filter(|t| *t > rest[0].1);
            let page = rest.into_iter().filter(|e| next.is_none_or(|n| e.1 < n) && (last || e.1 < end)).collect();
            (page, next.map(|n| n as f64))
        }
        fn serial(&self, fight: usize) -> Vec<Event> {
            let mut out = Vec::new();
            for slice in 0..self.slices[fight] {
                let mut from = Some(slice as f64 * 100.0);
                while let Some(at) = from {
                    let (events, next) = self.fetch(fight, slice, at);
                    out.extend(events);
                    from = next;
                }
            }
            out
        }
    }

    #[test]
    fn same_order_and_events_as_one_after_another() {
        let mut r = Random(1);
        for round in 0..150 {
            let night = Night::random(&mut r);
            let mut fights = night.fights();
            // alguns no disco; destes, um ou outro não se deixa ler
            let broken: HashSet<usize> = (0..fights.len()).filter(|_| r.below(4) == 0).collect();
            for f in &mut fights {
                f.stored = if r.below(3) == 0 { 1 + r.below(30) as usize } else { 0 };
            }
            let waits: Vec<u64> = (0..64).map(|_| r.below(600)).collect();
            let (flying, most, asked, turn) = (AtomicUsize::new(0), AtomicUsize::new(0), Mutex::new(Vec::new()), AtomicUsize::new(0));
            let nap = || std::thread::sleep(Duration::from_micros(waits[turn.fetch_add(1, SeqCst) % 64]));
            let (mut got, mut pages) = (Vec::new(), 0);
            run(
                &fights,
                |f| {
                    nap();
                    (!broken.contains(&f)).then(|| night.serial(f))
                },
                |f, s, from| {
                    most.fetch_max(flying.fetch_add(1, SeqCst) + 1, SeqCst);
                    asked.lock().unwrap().push((f, s, from as i64));
                    nap();
                    flying.fetch_sub(1, SeqCst);
                    Ok(night.fetch(f, s, from))
                },
                |step| {
                    match step {
                        Step::Page(_) => pages += 1,
                        Step::Ready { fight, events, stored } => {
                            assert_eq!(stored, fights[fight].stored > 0 && !broken.contains(&fight));
                            nap();
                            got.push((fight, events));
                        }
                        Step::Unused { .. } => panic!("sem erro, tudo é analisado"),
                    }
                    Ok(())
                },
            )
            .unwrap();
            let expected: Vec<_> = (0..fights.len()).map(|f| (f, night.serial(f))).collect();
            assert_eq!(got, expected, "rodada {round}");
            for (f, events) in &expected {
                assert_eq!(events, &night.events[*f], "nada some nem repete na borda das fatias");
            }
            assert!(most.load(SeqCst) <= WORKERS);
            // as mesmas consultas de baixar um por um, nenhuma repetida
            let mut asked = asked.into_inner().unwrap();
            asked.sort();
            let mut one_by_one = Vec::new();
            for f in (0..fights.len()).filter(|f| fights[*f].stored == 0 || broken.contains(f)) {
                for s in 0..night.slices[f] {
                    let mut from = Some(s as f64 * 100.0);
                    while let Some(at) = from {
                        one_by_one.push((f, s, at as i64));
                        from = night.fetch(f, s, at).1;
                    }
                }
            }
            assert_eq!(asked, one_by_one);
            assert_eq!(pages, asked.len());
        }
    }

    #[test]
    fn an_error_in_any_page_stops_the_night_and_keeps_what_is_whole() {
        let mut r = Random(2);
        for _ in 0..40 {
            let night = Night::random(&mut r);
            let mut total = 0;
            let fetch_all = |count: &mut usize| (0..night.slices.len()).for_each(|f| (0..night.slices[f]).for_each(|s| {
                let mut from = Some(s as f64 * 100.0);
                while let Some(at) = from {
                    *count += 1;
                    from = night.fetch(f, s, at).1;
                }
            }));
            fetch_all(&mut total);
            for bad in 0..total {
                let (asked, after) = (AtomicUsize::new(0), AtomicUsize::new(0));
                let failed = std::sync::atomic::AtomicBool::new(false);
                let mut seen = Vec::new();
                let error = run(
                    &night.fights(),
                    |_| None,
                    |f, s, from| {
                        if failed.load(SeqCst) {
                            after.fetch_add(1, SeqCst);
                            std::thread::sleep(Duration::from_millis(1));
                        }
                        if asked.fetch_add(1, SeqCst) == bad {
                            failed.store(true, SeqCst);
                            return Err(format!("429 na consulta {bad}"));
                        }
                        Ok(night.fetch(f, s, from))
                    },
                    |step| {
                        if let Step::Ready { fight, events, .. } | Step::Unused { fight, events } = step {
                            seen.push((fight, events));
                        }
                        Ok(())
                    },
                )
                .unwrap_err();
                assert_eq!(error, format!("429 na consulta {bad}"));
                assert!(after.load(SeqCst) < 2 * WORKERS, "só o que já estava saindo");
                let mut fights: Vec<usize> = seen.iter().map(|(f, _)| *f).collect();
                assert!(fights.is_sorted());
                fights.dedup();
                assert_eq!(fights.len(), seen.len());
                assert!(seen.iter().all(|(f, events)| *events == night.events[*f]), "só fights inteiros");
            }
        }
    }

    #[test]
    fn an_error_from_the_analysis_or_a_panic_does_not_hang() {
        let fights = || (0..30).map(|_| Fight { starts: vec![0.0; 4], stored: 0 }).collect::<Vec<_>>();
        let fetch = |_: usize, _: usize, at: f64| Ok((vec![0u8], (at < 5.0).then_some(at + 1.0)));
        let ready = |step: &Step<u8>| matches!(step, Step::Ready { fight: 3, .. });
        assert_eq!(run(&fights(), |_| None, fetch, |s| if ready(&s) { Err("analise".into()) } else { Ok(()) }).unwrap_err(), "analise");
        let caught = |f: Box<dyn FnOnce() + std::panic::UnwindSafe>| std::panic::catch_unwind(f).is_err();
        assert!(caught(Box::new(move || drop(run(&fights(), |_| None, fetch, |s| if ready(&s) { panic!("de propósito") } else { Ok(()) })))));
        assert!(caught(Box::new(move || drop(run(&fights(), |_| None, |f, _, _| if f == 5 { panic!("de propósito") } else { Ok((vec![0u8], None)) }, |_| Ok(()))))));
    }

    #[test]
    fn a_stalled_request_stops_neither_the_other_three_nor_the_analysis_before_it() {
        let fights: Vec<Fight> = (0..30).map(|_| Fight { starts: vec![0.0, 1.0], stored: 0 }).collect();
        let (fetched, ready, moved_on) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
        run(
            &fights,
            |_| None,
            |f, s, _| {
                if (f, s) == (5, 0) {
                    // só responde depois que os fights antes dele foram analisados e a espera encheu
                    for _ in 0..10_000 {
                        if ready.load(SeqCst) == 5 && fetched.load(SeqCst) >= 10 + LATER_PAGES {
                            moved_on.store(1, SeqCst);
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(1));
                    }
                }
                fetched.fetch_add(1, SeqCst);
                Ok((vec![f], None))
            },
            |step| {
                if let Step::Ready { fight, .. } = step {
                    assert_eq!(fight, ready.fetch_add(1, SeqCst));
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!((moved_on.load(SeqCst), ready.load(SeqCst)), (1, 30));
    }

    /// Enquanto um fight é analisado: de fights curtos esperam poucas páginas; se o próximo da fila é longo,
    /// ele usa o limite todo.
    #[test]
    fn short_fights_wait_in_small_numbers_and_a_long_next_one_in_full() {
        for (next, limit) in [(3, LATER_PAGES), (60, MAX_PAGES)] {
            let fights: Vec<Fight> = (0..30).map(|i| Fight { starts: vec![0.0; if i == 6 { next } else { 3 }], stored: 0 }).collect();
            let (here, waiting) = (AtomicUsize::new(0), AtomicUsize::new(0));
            run(
                &fights,
                |_| None,
                |_, _, _| {
                    here.fetch_add(1, SeqCst);
                    Ok((vec![0u8], None))
                },
                |step| {
                    if let Step::Ready { fight, events, .. } = step {
                        if fight == 4 {
                            std::thread::sleep(Duration::from_millis(200));
                            waiting.store(here.load(SeqCst), SeqCst);
                        }
                        here.fetch_sub(events.len(), SeqCst);
                    }
                    Ok(())
                },
            )
            .unwrap();
            let waiting = waiting.load(SeqCst);
            assert!(waiting >= limit && waiting < limit + WORKERS, "{waiting}, e o limite é {limit}");
        }
    }

    #[test]
    fn a_slow_analysis_holds_the_downloads_back() {
        // 60 fights de 4 páginas, 6 no disco com 20 páginas cada: sem limite, seriam 300 na memória
        let fights: Vec<Fight> = (0..60).map(|i| Fight { starts: vec![0.0, 1.0, 2.0, 3.0], stored: if i % 10 == 9 { 20 } else { 0 } }).collect();
        let (here, most) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let add = |n: usize| {
            most.fetch_max(here.fetch_add(n, SeqCst) + n, SeqCst);
        };
        run(
            &fights,
            |_| {
                add(20);
                Some(vec![0u8; 20])
            },
            |_, _, _| {
                add(1);
                Ok((vec![0u8], None))
            },
            |step| {
                if let Step::Ready { events, .. } = step {
                    std::thread::sleep(Duration::from_millis(2));
                    here.fetch_sub(events.len(), SeqCst);
                }
                Ok(())
            },
        )
        .unwrap();
        // o limite, mais o fight que o analisador espera e o que já estava saindo
        assert!(most.load(SeqCst) <= MAX_PAGES + 20 + WORKERS, "{}", most.load(SeqCst));
        run::<u8>(&[], |_| None, |_, _, _| unreachable!(), |_| unreachable!()).unwrap();
    }
}

# User guide

[← Back to README](../README.md)

## Install

1. **[Download the installer](https://github.com/keter45/wipe-cause/releases/latest/download/WipeCause_x64-setup.exe)** (`WipeCause_x64-setup.exe`). Windows 10 or 11 (the app uses WebView2, which comes with Windows).
2. Open the file. The first time, Windows may show *"Windows protected your PC"*: click **More info → Run anyway** (the app doesn't have a paid signing certificate yet).
3. Done. The app **updates itself** when a new version comes out: a banner announces it and one click installs it; no need to download it again.

### Or use it online

**[Open Wipe Cause in the browser](https://wipe-cause.pages.dev/)**, no install: New analysis shows the essentials in 3 steps (the combat log in game, the `Logs` folder and your Warcraft Logs account). Choose WoW's `Logs` folder (in Firefox, drag the folder onto the page), drag a `WoWCombatLog-….txt` or open a Warcraft Logs report. It's the same analysis as the app, running inside your browser — the log never leaves your PC. With the folder, New analysis lists the nights as in the app, and **Follow the raid** re-analyzes each pull while the tab is open. In Chrome and Edge the folder is kept for your next visits; in Firefox it lasts until the page reloads. Automatic live uploads after each pull (Discord and guild site) need the app. Warcraft Recorder videos (local folder and guild cloud) also work in the browser. To link straight to a pull, add the Warcraft Logs report and fight: `?report=<code>&fight=<id>` (Warcraft Logs has to be connected; without `fight` it opens the night summary).

> [!TIP]
> The analysis runs locally on your PC — nothing leaves it unless you publish for your guild on the site. The Warcraft Logs account is optional and used to view guild logs, fill in what your log missed, publish to the guild site and fetch parses/Performance/Tier.

### First steps

The first time, the app opens on **Settings** with a step-by-step guide (afterwards it lives in *Settings → How it works*):

1. **WoW logs folder** — found automatically on most PCs (`World of Warcraft\_retail_\Logs`).
2. **In game** — in *Options → Network*, turn on *Advanced Combat Logging*; before the first pull, `/combatlog` (or the Warcraft Logs uploader, which turns it on by itself).
3. **Sign in with Warcraft Logs** (recommended) — with your account the app sees your guild's logs, completes what your log missed, turns live mode on by itself and shows everyone's parse. No key or client to create.
4. **Optional** — turn live on when WoW opens (with the app closed, the game opens Wipe Cause minimized in the tray, already live; a light watcher with no window starts with Windows), Warcraft Recorder videos, Discord and AI.

## How it works

### 1. Pick the night

![Pick the night screen: boss filter bar with The Twin Fangs selected and two nights with that boss](screenshots/en/logs.png)
<p align="center"><i>One line per night, with each night's bosses. The filter shows only one boss's nights.</i></p>

**New analysis** brings together the logs on your PC and the guild's Warcraft Logs reports, one line per night. **Analyze** uses your PC's log (fast, no download); **Analyze all** reads one by one the logs in the list that haven't been analyzed yet and saves them in the history, for Progress. The logs folder includes the Warcraft Logs uploader's `warcraftlogsarchive`. Dungeon-only (M+) logs don't show up. **Guild / Pug / All** separates the guild raid from raids with other characters and random people: by the core of players that repeats across your nights (one log can have both, split boss by boss). To find a boss's nights, filter by it (and by difficulty) in the bar above the list; the choice is remembered. **Open file…** analyzes a log from somewhere else; **Detect** goes back to the automatically detected folder and **Change folder** picks another one.

Bosses and pulls that **aren't in your log** but are on Warcraft Logs (you left early, joined late, were away) show a download icon, and nights that only exist on Warcraft Logs (the last 30 days) show **Download**. **Complete** downloads only what's missing — it takes a few minutes, so you decide; after the first download, reopening is fast. Dungeons (M+) are left out, and wipes shorter than 30s are ignored.

Every analysis is saved in the sidebar under **Nights**, with its date: **Pin** keeps it, **Delete from history** removes one and **Delete all unpinned analyses** cleans up the rest. At the top of an open night, **Re-analyze the log** reads it again (after an app update or a rule change), **Saved nights** opens the history and **Pick another night…** goes back to the list. In a browser without the app's core, the sidebar shows **Open JSON report**, which opens a report made with `wipe-cli analyze <log> --json`.

### 2. See why you wiped

In the header corner, the big number with a bar is the pull's progress (the phase and its health, or the main boss); other bosses sit on a smaller line and adds are grouped by name (e.g. Manifestation of Dread ×3). The top of the pull is the **verdict**: where the boss ended, the wipe's **trigger** (the mechanic failure that set off the deaths in the collapse: those in the 30 s up to the wipe call or the N-th death; isolated deaths minutes earlier don't count) and the mechanic mistakes that caused the wipe, with who made them (the other mistakes and warnings open under **Show N other mistakes and warnings**) (see the [pull screenshot](screenshots/en/pull.webp)). Below it, the tabs. Each mistake with an ability has **▶ Replay m:ss**, which opens the Replay tab a few seconds before it happened, and, when the pull has a Warcraft Recorder video, **Video**, which plays the recording from 5 s before the same moment.

When the raid gives up (after a disaster, several players stop casting at the same time and die), the pull shows **Wipe call** (or **Possible call**, when the signal is weaker). With a sure call, what happens after it counts like the death cutoff: nobody is blamed for dying on purpose.

| Deaths | Mechanics |
|---|---|
| ![A death's details: spike, debuffs at the time of death, a map with everyone's position and the last 15s](screenshots/en/death.webp) | ![Mechanics tab: Stir the Depths with who was caught and how many times, and Eternal Venom with each player's stacks](screenshots/en/mechanics.webp) |
| Up front, the essentials: **How they fell** (health over the last 10 s and the hits that mattered), **Damage × healing** and **At the time** (defensive, healthstone and potion). Below, the debuffs, the death replay and, collapsed, every event of the last 15 s. | Each boss mechanic with who failed it, how many times, the first time and how to avoid it. |

- **Interrupts**: casts that went through, who kicked, who tried and missed, who could have and didn't — and, with the assignments pasted, whose turn it was.
- **Players**: damage done and taken, defensives, potions and each player's **score**.

![Players tab: table with each player's 0–100 score, DPS, HPS, damage taken, deaths and defensives](screenshots/en/players.webp)
<p align="center"><i>The 0–100 score takes off points for mechanic mistakes, a missed turn in the interrupt assignments and a decisive death.</i></p>

## Night and boss summary

![Night summary: raid time, downtime, one card per boss with the result and the night's timeline](screenshots/en/night.webp)
<p align="center"><i>The night summary: raid time, downtime between tries, one card per boss and the timeline with the breaks.</i></p>

The cards of both summaries collapse and expand, and the app remembers the choice. In the night summary, **Death severity: DPS** shows, for each DPS with at least 30% of the night's pulls and a death that counts, what was still available at that moment: big defensive, healthstone and potion (not counting deaths after the wipe call or those from a mechanic that kills the raid: 5 or more deaths within 1.5 s, or a hit that is always a wipe on that boss).

In the **boss summary**: the best pull, the top cause of the wipes, progress pull by pull, the **Wipe causes** table (mechanic, trigger, deaths and failures), the boss's timeline with the breaks, the villains and heroes scoreboard and the downtime.

![Boss summary: best pull 5.8%, top cause Stone Breaker, progress chart per pull and the start of the group metrics](screenshots/en/boss.webp)

### Group metrics

Pick the mechanics that matter to the group under **Add metric** (the ones that failed most come first). Each one becomes a card with the failures pull by pull — click a bar to open the pull —, who failed and who helped. On hit metrics (avoidable damage, tank range and positioning), the card also shows the **damage taken**: in total, per player and per pull. The **Deaths without pot/defensive** metric lists the deaths where a defensive, health potion or healthstone was available and unused (no wipe call or mass wipe): each player shows a pot icon (potion and healthstone) and a defensive icon, with each item on hover, and the **Died having used everything** list shows who died with nothing left. In **Who failed**, each line shows the hits and, next to them, in how many of the pulls they played on that boss the person got hit (**81× · 14/14**; hover to read it in full), so someone who joined mid-night doesn't look better than they did. You can reorder and remove them; the choice is saved for that boss. Each metric is a card in the boss summary's *Share*: you can send just one.

**Damage on target:** at the end of **Add metric**, pick a target (the most-hit first), where to count from (the pull start or the start of a phase) and the window (e.g. 0:30 to 1:00). It becomes a card with the raid's damage on that target within the window, try by try (average and best), and who hit it most. Add as many as you want: each target and window is a card. Tries that didn't reach the window are left out; nights saved before v0.55 need a reanalysis to have per-target damage.

![Group metrics: Stir the Depths, Visceral Burst and Eternal Venom cards with the failures per pull, who failed and who helped](screenshots/en/metrics.webp)

### Where the stacks came from

For stacking debuffs, like Eternal Venom on The Twin Fangs, the app tells where every stack came from: the **avoidable** ones (waves, an orb landing on you, Vile Flood, the Corrosive Spit line), the unavoidable ones and the ones that were removed. The rule only blames whoever took an avoidable stack.

![Where the Eternal Venom stacks came from: 601 avoidable, 3,774 unavoidable and the table per player](screenshots/en/stacks.png)

### Intermission times

Phases where the boss is immune until the raid solves the mechanic are timed pull by pull, with the best of the night for each one.

![Vitriolic Stasis time pull by pull on Entombed Sentinels, with the best time for each one and the deaths in the phase](screenshots/en/phase.png)

### Healing CDs from the note

The section opens on a **timeline**, which works without a note: the raid's damage, the low raid and the hits on top; below, one group per player with a line per CD and a bar for each use (useful heal × overheal; damage reduction; healing CD with no measurement), with the alerts **no damage**, **high overheal** and **stacked**. A thin line after each bar runs until the CD is back. **Gaps** are the red columns: high damage or a low raid with no CD active, with the CDs that were available (in the night, "in X of Y pulls"). With a note, each line shows at its called time in the colour of its state, and "not used" gives the cause: on cooldown, used at another time or not used in the pull. The tables below are under **Details**.

Paste the addon CD note (NSRT, the one MRT shows) in the **Healing CDs** section at the end of the boss summary (it collapses and expands), or in the pull tab. Each line is matched to the player cast: **on time** (within 10 s), early, late or not used, and no blame when the phase was not reached, ended before, the player died or does not have the spell. The app measures and removes the addon clock offset in each phase (on The Coiled Altar, the addon P2 starts about 8 s later). When the note changes between tries, click **New version** before editing: each pull is judged by the version that applied to it. The same box serves the interrupt assignments, which come from the `intstart`…`intend` block. The section also shows the **boss hits** (unavoidable damage over 80% of the raid's combined max health, tanks excluded, in 5 s): whether each line covered the hit, heals used with no damage around, and hits with no CD in the note. Each CD heal shows its **overheal** against outside healers of the same spec (and the night number next to it in the pull tab); two heals on the same hit with high overheal are marked **stacked**. In the boss summary, **Suggested note** lists one-step changes for each version (add a free CD on an uncovered hit, move a line used on time but off the hit): tick the ones you want and **Copy** returns the pasted note with only those changes. Rules (in Portuguese): [heal-cd-note.md](heal-cd-note.md) (section 9 for the timeline).

## More features

### 🔴 Live mode and Discord

With **Live** on (at the top), the app follows the most recent `WoWCombatLog` in the logs folder. Without WoW open on this PC and with a Warcraft Logs account, it follows the guild's live log (someone needs the uploader's *Live Logging* on); with *Turn live on by itself* (Settings → Warcraft Logs), it starts as soon as the guild starts the raid. When a pull ends, it re-analyzes the log in a few seconds, opens the new pull and shows a notification — you can see why you wiped before the next pull.

Closing the window leaves the app in the tray (near the clock) with live mode running; click the icon to bring it back and use **Quit** in the icon's menu to close it for good.

The pull notification has a field to note the reason for the wipe right away, the way the raid saw it (it doesn't disappear while you type). The note is saved on the PC, shows at the top of the pull (where you can edit it later), marks the pull in the list, goes on the share card and into the "Ask the AI" context.

In **Settings → Discord**, paste the raid channel's webhook. In live mode, everything arrives as an image (the same card as *Share*): on every wipe, the reason for the wipe; on every kill, the boss summary; and at the end of the raid (live turned off or 30 min with no new pull), the checked cards of the night summary and, for each boss with no kill that night, those of the boss summary. The pull, the boss summary and the night summary can also be sent right away through *Share*, and arrive just like the automatic ones (same title and the clip on a wipe). Each automatic post (wipe, kill, night summary and the wipe clip) turns on and off separately, and **Send test** checks the webhook. The **Discord** button at the top pauses and resumes automatic posting without touching the options (*Share* keeps working).

### 📤 Share

The pull, the boss, the night, a boss's Progress, a player's performance and solo mode have **Share**: it builds a card to **copy as an image** and paste on Discord/WhatsApp, **save as PNG or HTML** (and **PDF** with clickable links, in the Full version) or **send the image to Discord** through the configured webhook. When the pull has mistakes that led to the wipe, it also has **Save try recap clip (WebP)** and **Message to Discord**, a text message about the pull or the boss.

In the **night summary** and the **boss summary**, the image is the screen itself, the way you left it (the metrics you picked, the lists you opened with "+N") ([design](designs/page-share.md), in Portuguese). The menu has **Checked (N)**, only the checked cards, or **Whole page**, all of them. **Choose cards** puts a checkbox on each card on the screen and a bar at the bottom with **All**, the count, **Copy image**, **Save image (PNG)** and **Image to Discord**; `Esc` or **Done** leaves. You can check only one metric's card and send just that. The choice is saved for each screen (night and boss) and also applies to the automatic posts in live mode; a new metric starts checked. On Discord, a tall page is cut into images of up to ~1600 px, one per message.

On the other screens, each card has two versions:

- **Summary** (default, and what goes out automatically in live mode): the essentials at a glance. For a pull, the verdict, the top 3 findings, the decisive deaths, who scored below 80 and the failure map; for solo, your numbers against the reference and the 3 most costly mistakes.
- **Full**: everything open, wider. Every death in order, the mechanics with who failed them, the interrupts that went through and the player table (pull); the stretches where the reference pulled ahead, cooldowns and extra damage taken (solo); rotation, potions and setup (performance).

### 🏰 Guild nights on the site

The **Guild** button, at the top of the screen with a night open, publishes the night with the replays on the site ([design](designs/guild-share.md), in Portuguese). Whoever publishes signs in with Warcraft Logs and must have a character in the guild. Nights are stored in a compact binary format with Zstd ([design](designs/guild-compact-storage.md), in Portuguese), ~70% smaller and decompressed in the visitor's browser (compatible with older nights; republishing frees space), with the night's replays packed into a single file. Then **Copy guild link** gives the link: only members signed in with Warcraft Logs who have a character in the guild see the published nights and videos on **Home** (described below), without needing the log. Officers and the GM can connect a Warcraft Recorder cloud account (preferably read-only) in **Settings → Guild** so every guild member sees the guild's POVs straight from the link with zero setup. In the desktop app with live mode on, each new pull goes on its own and the button turns into **On the guild site** with the time of the last upload ([design](designs/guild-live-publish.md), in Portuguese); you can turn it off in **Settings → Guild**. If someone else already published the same night, the app shows both versions and you pick which one stays.

**Settings → Guild** has the link, the published nights (you can delete them) with the space the guild used, **Nights in your history** to publish the missing ones at once (with automatic retry/backoff and pacing between requests to avoid Cloudflare blocks) and, for officers and the GM, **Make a new link**, which turns the old link off for everyone.

### 👁️ Viewing link (experimental)

It's an experimental feature and stays hidden: in **Settings → About**, tap the version 7 times to show the **Experimental** group (the "Turn off experimental features" button hides it again). In **Experimental → Viewing link**, turn the switch on to get a link that opens this app in someone else's browser, **view only**: nights, pulls, replay and Progress, with no way to analyze, delete, tune rules or send anything. New analyses show up on their own: with live mode on, within 5 s, and whoever is on the last pull jumps to the new one, with the corner notice; the top bar shows the sharer's live status. The link works while the app is open, and turns on by itself when the app opens if you left it on. The data goes through a free Cloudflare tunnel (the first time, the app downloads `cloudflared`, ~60 MB).

**Fixed link:** connect GitHub on the same card (a token with the `gist` scope; the "Create a token on GitHub" button opens the page with it already checked). The app keeps the current tunnel address in a secret Gist on your account, and the link becomes `keter45.github.io/wipe-cause/?v=…`, on the Wipe Cause site, the same every day. With the app off, whoever opens it sees "the sharer's app is off", and the page keeps trying on its own. Without GitHub, the link is the tunnel's (`….trycloudflare.com`) and changes every time it opens.

With the link on, every message the app sends to Discord (wipe, kill, night recap, Share) ends with "👁️ Watch live" and the link (the fixed one, if GitHub is connected).

Whoever opens the link (guild or viewing link) lands on **Home**: the current try with its result (boss %, **Best try** badge, cutoff note and a bar of how far it got), the trigger, the first death, deaths over time (one dot per death in the class color, with a visual legend and a **See details →** link) and the mistakes with bars (with a **See mechanics →** link); beside it, the boss over the night (best try, tries, time in combat, what wiped you most and who died most). A toolbar above the try lets visitors switch ready-made presets (**Essential**, **My character**, **Healer**, **Full view**), pick their own character to show the **You in this try** card (with a jump to Solo mode and a 1-click return to **All (Staff)**), and open **Customize** to toggle each section on Home (saved locally in the visitor's browser, with **Reset to default**). The **Group metrics** you picked in the boss summary show up in the try too: how many times in that try (the bar goes up to the night's worst try) and who failed. Below sits the try's **Replay**, on the same page: each ▶ (trigger, first death, personal card, each mistake) and each death dot take the replay to a few seconds before that moment and play it, with the player selected. A strip with one bar per try (with an **All / Best / Kills** filter and a star on the best try) moves from try to try (the ← → keys too). In the full pull analysis, secondary technical tabs (`Interrupts`, `Healing CDs` — kept visible in the viewer's `Healer` preset — and `Boss abilities`) tuck into **More ▾**; in viewer mode, **← Back to summary (Try #N)** also appears at the top. The page follows the new try on its own; anyone who goes back to an older try sees a button for the new one. On a phone, the link opens only that page, in one column; the logo goes back to it.

The link shows the screen the way you left it: the healing CD note, the group metrics picked for each boss, the open or collapsed cards, the WCL parses and the replay layers. When you change something, whoever has the link open sees it within half a minute, without being able to edit. Pull notes, marks and settings are not sent.

Anyone with the link sees the whole history, including player names. **Make a new link** changes the key and deletes the fixed link: anyone with the old one loses access.

### 🧮 Player score

Each player gets a 0–100 score per pull: it starts at 100 and loses points for:

- **mechanic mistakes**, by the rule's severity, up to 3 per mechanic. A tank's avoidable damage weighs half, since they often take it on purpose to hold or position the boss;
- **missing their own turn** in the interrupt assignments;
- **a decisive death**, more if they had a defensive left.

At the end it weighs the time alive until the first death and, on a kill, the **Warcraft Logs parse**: from 50 (the median) up it loses nothing; below it loses proportionally, up to 30% (parse 25 loses 15%). Wipes have no parse, so they skip this part. The parse is fetched once (with the night's report set and the Warcraft Logs account connected) and saved in the app. A death in a **mass wipe** (more than 5 deaths within 1.5s — explosion, Execution, enrage) doesn't count: it's a consequence of the wipe, and the blame goes to the mechanic and whoever caused it. It shows in the Players tab (hover to see the deductions), as an average on the boss scoreboard and per night in Progress.

### 🤖 Ask the AI

Every pull has an **Ask the AI** tab: the AI gets a dossier of the pull (the boss mechanics with the rules' tips, verdict, deaths, defensives, positions, interrupt assignments, dispels, notes and a summary of the night's other pulls) and answers only from it. You can read the dossier, with its size, in **View dossier**.

It works with any provider using OpenAI's chat format, with presets for free options: **Google Gemini** and **Groq** (free plans with no card), **OpenRouter** (`:free` models) and **Ollama** (runs on your PC, free and offline), chosen in **Settings → Ask the AI**. The API key is kept in the Windows Credential Manager. On free plans, the provider may use the questions to train models — the dossier includes player names.

### ⚡ Performance

Each pull's **Performance** tab compares a player with the **top players of the same spec on Warcraft Logs**, with a similar item level (and a similar kill time, if the pull was a kill). In progression there's no kill time: the top's fight is cut at the same time the player stayed alive, so a 2:30 wipe is compared with the first 2:30 of the kill.

- **At the top**: in guild mode, the player (the app remembers the choice). On one line, **Compare with** (Tops, In the raid or Bot; for healers, the **Similar comp** badge takes its place), the reference (click to change it), the Warcraft Logs menu and **Share**. Below, four numbers with a bar against the reference: damage (or effective HPS) per second alive, idle time, cooldowns on time and rotation score. Clicking a number opens the tab that explains it.
- **For the next pull**: a single list, from what cost the most to what cost the least, joining your mistakes and what the reference did differently (a cooldown with fewer uses or used late, an ability cast much less, potion, procs). Each row has the moment (▶ in the video), the cost as a bar and you × reference. Three in view, the rest under **N more**; what you did right shows with ✓.
- **Tabs** (the page opens on the one for the costliest mistake):
  - **Where you lost damage**: your damage every 5s against the reference's, with the time you stood idle, the boss hits after which you stopped (◆) and the stretches with the biggest difference: click a number to see that stretch's casts side by side, on a ruler in seconds, with the time each of you stood idle (hatched) and how many casts each made. Click an ability to see only its casts on both rows. For healers, **Healing**.
  - **Cooldowns**: one row per cooldown, with the reference's uses behind, yours as dots and the time it sat ready and unused in red. Those on time are grouped below. Click a use to see the casts of the next 20s next to the reference's same use.
  - **Opener**: the tops' opener, with **missing** under what didn't make it into yours.
  - **Casts**: casts per minute of each ability as bars, starting with only the differences (**All** shows the rest). Collapsed below: potions, extra damage taken and setup (stats, talents, items, enchants and gems).
  - **Spec guide**: key points and priority, with **you missed here** on the rows where you made mistakes.
- **Share**: the player's report becomes a card (see [Share](#-share)) — for people who don't have the app.

To use the tops, sign in with Warcraft Logs in **Settings → Warcraft Logs** (the tab shows a **Connect** button that opens it). Your own API client ([warcraftlogs.com/api/clients](https://www.warcraftlogs.com/api/clients/)) is an advanced option on the same screen, kept in the Windows Credential Manager. Queries only send the boss, spec and report codes; responses are cached. To compare with someone from your own raid, pick **In the raid** in **Compare with**, in the same tab. If the night's report link is set, the pull also gets links to your fight on Warcraft Logs and WoWAnalyzer; with a top as the reference, the tab also links to their Raider.IO and Warcraft Logs profiles and to both logs side by side.

### 👤 Solo mode

At the top, **Guild / Solo** switches the app's focus. In guild mode, the question is why the raid wiped. In solo, it's how **you** can improve. "You" is whoever recorded the log; when analyzing from Warcraft Logs, or to look at another character, choose on the screen itself.

- **Pull → You tab**: at the top, four colored cards (green good, yellow attention, red bad, gray context only): output, rotation, survival and mechanic mistakes. Then **For the next pull**, the same list as in [Performance](#-performance), and **Survival and mechanics**: your deaths and mechanic mistakes, each with a **replay** of the seconds before (your path, the hits you took, what was on the ground), and the defensives the spec's tops use on this boss's mechanics. The rotation card opens the Detailed comparison.
- **Pull → Detailed comparison tab**: the [Performance](#-performance) screen for you: the [spec's base rotation](#-rotation), cooldowns, opener, casts and guide, against a reference (a top of your spec on Warcraft Logs, someone in the raid or yourself on another pull). For healers, the first tab is the [healing comparison](#-healers), and the Warcraft Logs search brings kills from other guilds with at least 70% of our healer composition; under Cooldowns, on which boss mechanic the reference uses each big cooldown.
- **Night and boss summary**: your pulls boss by boss, the best of each and the mistakes that repeat.
- **Progress**: a boss across the saved nights: your best output, rotation, deaths and mechanic mistakes per pull.

### 📜 Rotation

Each spec can have a **written base rotation** in `rotations/<class>-<spec>.yaml` (key points, priority per hero tree for single target and AoE, opener and checks), built from Wowhead's rotation guide and the patch's SimulationCraft APL and calibrated on the logs of the world's best players of each spec (what not even they do is dropped). In the **Performance** tab (and in solo mode's **You** tab), the player's log is read against it: efficiency (0–100), clear mistakes and tweaks, with the moment of each (▶ in the video), the opener and cooldown usage.

**Compared with the tops on this boss:** the app ships with the median of the world's best players of the spec on each raid boss. Every rotation item shows your number next to theirs; the **opener** is the tops' one on that boss and for your hero tree (it changes from boss to boss and with talents), compared with yours; along with: the ability they use much more or less on that boss (AoE vs single target), the cooldown they hold for later (or fire on the pull), when they drink the potion and where you stopped after a boss mechanic while they kept casting.

**Procs and cooldowns, how the tops decide:** the app finds in the tops' logs what spends each proc (Art of War → Blade of Justice, Divine Resonance → Hammer of Wrath...) and which cooldowns they fire together, and points out where you decide differently: the proc you let expire much more than they do ("Divine Resonance: you let 51% expire (tops 0%)"), the other abilities you cast with the proc waiting, the cooldown they use as soon as it's ready and you hold, and what they line up (Avenging Wrath with Wake of Ashes) and you don't, with the ▶ for each moment. Holding for a phase changes from boss to boss: with enough tops on the boss, the cooldown comparison is that boss's. Only what goes well beyond what the tops themselves do shows up, and a proc you never spent (another build) isn't flagged.

**The fight's context:** your rotation is compared separately in the stretches where you were hitting 1 enemy and in the AoE ones (3 or more), with that boss's tops: "AoE: the tops use Divine Storm for 80% of casts; you 20%". A pull much shorter than the tops' fight (a wipe in an early phase) doesn't compare the mix. Buffs and debuffs the tops keep up all the time through their rotation (not gear ones) become uptime checks on their own. And when a talent changes the tops' rotation on every boss (not just the AoE ones, where the fight is what changes it), whoever plays that build is compared with the tops of the same build.

In the **Performance** tab's comparison, the same decisions are also compared with the chosen reference, someone from the raid or a Warcraft Logs top (the app also downloads their buffs): "Explosive Shot: once ready, you take 8.8s to use it on average (Bettaozor 1.3s)". With a single log there's no way to tell what's normal, so only a big difference between the two that also goes beyond what the tops do shows up: what two good players do differently from each other is style, not a mistake.

Specs with a rotation: every damage spec — **Death Knight** (Frost, Unholy), **Demon Hunter** (Havoc, Devourer), **Druid** (Balance, Feral), **Evoker** (Devastation, Augmentation), **Hunter** (Beast Mastery, Marksmanship, Survival), **Mage** (Arcane, Fire, Frost), **Monk** (Windwalker), **Paladin** (Retribution), **Priest** (Shadow), **Rogue** (Assassination, Outlaw, Subtlety), **Shaman** (Elemental, Enhancement), **Warlock** (Affliction, Demonology, Destruction) and **Warrior** (Arms, Fury).

### 🤖 Bot (SimulationCraft)

In the **Performance** tab, **Compare with → Bot (SimulationCraft)** has SimulationCraft play the same character: your gear, talents, consumables and buffs (Bloodlust and Power Infusion at the same moments), on the night's kill (with no kill, the longest pull you didn't die in; if you died in all of them, the one you stayed alive longest), moving as much as the fight asked and without mechanics. What's left is rotation: the % of the bot's potential (with the bot's range over 1000 fights), **What to change first** with an estimate of the damage, and the decisions where you left the range of 20 bot fights. It doesn't show for healers.

In the boss summary, **Bot for the raid** simulates the whole raid; the Players table and Progress show each one's % of the bot's potential. The first time, the app downloads SimulationCraft (~15 MB); the simulation only runs in the installed app (Windows).

### 💚 Healers

Healing isn't compared with the tops: HPS is misleading (a raid taking extra damage, a raid built with few healers) and top logs get more distorted over time. The healer reference is **Mythic kills from other guilds** (8 per boss for each spec, taken from several pages of the ranking, without the top and without using the parse to pick), with the **healer composition closest to ours** and without distorted logs (raid taking too much damage or healing concentrated on one healer). Healers from your own raid are never the reference: they're who the analysis wants to help. Full rules in [docs/healer-analysis.md](healer-analysis.md) (in Portuguese).

- **Context, not a grade:** HPS, share of the healers' healing and raid damage taken, each with the reference range drawn.
- **What to adjust:** only where the reference does what is asked and you're outside its range: cooldown sitting, lost proc (Infusion of Light, Surge of Light, Strength of the Black Ox…), spec combos (Divine Toll inside Beacon of Virtue, Wild Growth before Convoke), Atonement/Renewing Mist/Rejuvenation on the raid, idle time while people were hurt, mana left at the kill and overheal above the reference.
- **Where the healing comes from:** each spell's share of healing, overheal and casts, yours and the reference's.
- **Cooldown timings:** on which boss mechanic most of the reference uses each big cooldown ("2nd Stir the Depths · reference +3 s · you +8 s"), on a timeline of the fight.

Healing counts absorbs (Power Word: Shield and other shields), as Warcraft Logs does.

Specs with healer analysis: **Discipline Priest**, **Holy Priest**, **Holy Paladin**, **Restoration Druid**, **Restoration Shaman**, **Mistweaver Monk** and **Preservation Evoker**.

### 🛠️ Tuning the boss rules

Every raid has its own strategy, so boss rules can be tuned without touching files:

- **Boss mechanics** (Mechanics tab, the **Mechanics** button on the boss summary, or the ⋯ on each mechanic and each verdict mistake): pick each mechanic's level, **Wipe cause**, **Severe**, **Light**, **Data only** (the numbers stay in Mechanics, Metrics and Progress without counting as a mistake) or **Hidden**, and give it a nickname ("Ghosts touching" instead of Malevolent Resonance; the game name stays next to it). Level and nickname apply right away, to every saved night, with no re-analysis; the ⋯ shows **Undo** right after the change. The boss mechanics screen has a search, filters (all, failed this night, tuned, hidden), a table of where each level shows up, **Track another boss ability** (a new rule starting as Data only) and **Your rules**, where you delete the rules you created. Each mechanic's **Advanced** section changes the analysis: whether to measure it (turned off, it leaves even the numbers; to keep the numbers without counting a mistake, use **Data only**), how many hits per player are tolerated, at how many stacks to warn, the maximum time until a dispel, the lethal stacks, a phase's good and slow times, who can be blamed and the tip and message texts (**Apply and re-analyze**). The ↺ goes back to the boss default. Only what differs from the default is saved, so your tuning keeps working when the app updates its rules.
- **Boss without rules**: on a raid boss the app doesn't know yet and where you haven't created rules, the verdict and the Mechanics tab show a three-step guide with the abilities to start with; **Create the first rule** takes you to the Boss abilities tab with the suggested ones marked. **Not now** removes the guide from that boss's verdict.
- **Progression focus (★)**: the mechanics holding progression back go into the verdict even when minor, come first and weigh 1.5× in the score.
- The **Boss abilities** tab lists each enemy ability with its source, hits and damage on players, includes the **Levels** menu to adjust how each boss mechanic shows across the whole app, and marks the ones a rule already uses (**has a rule**). **+ create rule** (Boss abilities tab): for something the rules don't catch, pick in plain language what that ability means ("taking this is a mistake", "must be interrupted", "stack that kills"…); the preview shows what it would flag in the pull.
- **Mark mistake**: for what the log can't prove (positioning, baits, assignments), mark in the pull who failed and what, as Severe or Warning — or "this death was the player's fault" in the death details. It goes into the verdict, the score and the AI context.
- **Export / Import**: send a boss's tuning to the officers so everyone uses the same setup.

Advanced changes, imports and new rules re-analyze the open log. Tuning is stored in `rule-tuning/<encounter_id>.json` in the app's data folder (`wipe-cli analyze <log> --tuning <folder>` applies it too).

### ✋ Interrupt assignments, dispels and special mechanics

In the **Interrupts** tab, paste the MRT/NSRT note (or write `Cast: Alice, Bob, Carol`, one line per add): the app checks cast by cast whose turn it was, who kicked, who covered and on which turn the cast went through — and the pull's verdict and Discord start pointing out who let it through.

The rules also cover:

- **`dispel`**: the time until each debuff is dispelled and who was left without one.
- **`phase_duration`**: timed phases, like the Vitriolic Stasis puzzle on Entombed Sentinels.
- **Stacking debuffs with sources**: where every stack came from (e.g. Eternal Venom on The Twin Fangs).
- **`exclusive_auras`**: who picked up two auras that must not be held together. E.g. Mark of Acid and Mark of Blood on Entombed Sentinels, when someone gets near the other boss mid-fight; swapping sides after the intermission doesn't count.

### 📍 Positions

With Advanced Combat Logging, each death (before the cutoff) comes with a **replay** of the 15 seconds before it: the player's path, health, every big hit they took (with the mechanic that killed them highlighted), the distance to the nearest boss and everyone around, plus who was within 8 yards at the moment. Mechanics that depend on movement or stacks get the same replay: one per culprit for avoidable damage, positioning, stacking debuffs and the double mark (with every hit marked as a red ring), and one per failure for collective ones (soaks, explosions, the purple orb's detonation). The log doesn't record pools or droplets, but it does record where each player was when one hit them: every replay draws those spots on the ground (droplets, pools, soak circles, projectiles), colored by mechanic. The map draws the arena floor from wherever someone stood during the pull (the log has no map), with a 10-yard grid and scale, and opens on where the raid was during the replay and switches to a zoom on who it follows; drag to move the map and use the mouse wheel to zoom; space pauses and the arrow keys step through it. Boss casts show up too: the spell icon and a cast bar next to the boss while it casts, an arrow for where it was facing when it finished, the area of frontals like the Coiled Altar Severs (a triangle pointing at the boss target during the cast), and a strip under the map with every boss's casts over the replay.

On Mythic Coiled Altar, the app rebuilds where every orb was (who carried it, where each one was dropped, which ones Sever broke) and, at each detonation, points out who took an orb to another one sitting on the ground: "Rainface took the purple within 7 yards of a green on the ground". When nobody got close (e.g. a purple was left at the timer), it blames no one.

The **Replay** tab (under "The fight") plays the whole pull, top-down: the app re-reads just that pull from the combat log and shows everyone moving from start to finish, with boss frontals, ground marks, waves (Ula'tek's tail Caustic Waves come out of a dot outside the arena, with a dashed front, toward whoever they hit; a wave that hit no one is not shown) and ghosts. Like the Warcraft Logs replay, everything sits on the map itself: boss health with the cast in progress (click it to see the damage each player did to that boss), meters for damage done, damage taken, damage taken by ability, healing done and healing received up to that moment (click a category to open it, right-click to go back), and raid frames with each player's health, whether they're dead and the crucial debuff they carry (the ones the boss rules know about), with the stack count in the icon corner (the raid frames can be collapsed to free up the map). Right under the map, a timeline marks phases, deaths, serious mechanic failures and boss frontals (**One lane per mechanic** splits the failures into one lane each), and clicking any of them jumps to just before it. Like on Warcraft Logs, each lane has its **Name** and **Count** in the severity color, each mistake is a tick in the severity color (what went right, a short green tick) and boss casts that last show as a bar underneath; the mouse wheel zooms into it (Shift + wheel moves sideways), and speed goes from 0.25× to 8×. Above it, on a single row with the clip, the speed and the current time in large type, the pull's **key moments** (first severe mistake, first death, mistake peak, wipe call or, without one, the end of the analysis) take you straight to each one, with arrows to step between them. Deaths packed together become a bubble with the count, and clicking it zooms in. In **Levels**, pick each ability's level (the same as on the Boss mechanics screen; the default comes from the boss): Wipe cause and Severe show on the timeline, Light and Data only sit in a collapsed group that opens with a click, and hidden ones disappear. The part after the wipe call is hatched. With a player selected, only their deaths and mistakes stay lit, and a block shows when they had each debuff from the rules and each defensive, with the % of the pull. Any replay turns into an animated clip (WebP) with the Clip button (a part of up to 30 s, framing **Whole raid** or **Focused**, and zoom), to save or send to Discord; from the pull's Share menu and in live mode, each wipe goes to Discord with the card and a clip of the mistakes that led to the wipe, in sequence (it can be turned off in the Discord settings). Click a player on the map or in the raid frames to follow them: their path is highlighted, and a panel shows their health, active debuffs and defensives, their deaths and mistakes in the pull, and everything that happened to them in the last 15 seconds (damage taken with the mechanic behind it, healing, casts, interrupts, dispels). The map also draws what the boss leaves around: on Coiled Altar, the purple and green orbs on the ground with the purple's danger radius, a ring around whoever carries one, the area around the carrier and the spinning axes (in P2 the axes disappear and only come back when they hit someone; the log only shows where an axe is now and then; if someone walks where it would be without taking damage, it fades out, marking where it was). Raid defensives with an area (Anti-Magic Zone, Darkness, Spirit Link Totem, Power Word: Barrier) show up too, as a dotted green ring for as long as they last (what helps is green; danger such as areas, ground and pools uses warm colors), along with the adds that need interrupting, with their cast bar from the moment they spawn (it fills at the real cast speed, so a kicked cast stops where it was cut, and curses that slow casting such as Curse of Tongues stretch it) and the name of whoever kicked each cast (gone once interrupted or dead), the adds that must die and the lines they fire at their target. Soaks show as the circle where they'll land, with how many players are inside and how many are needed. Orbs disappear when the frontal breaks them (the raid gets one Venom Rupture stack per broken orb, so the app knows how many broke) and when the boss detonates the leftovers on dropping new orbs or changing phase. The world markers your group places show up too, like in game. The map is north-up, with the arena image underneath for the bosses that have one (every Venomous Abyss boss plus Kith'ix; Nymrissa Wavecaller has none yet) (from raidplan.io, aligned using where players stood in the logs) and the walkable floor outlined; everything outside it is dimmed. In the map corner, **Layers** picks what shows, in sections (on the ground, over heads, areas and details: countdowns, the next frontal and cast, animations, player CC, warlock gateways, who interrupted the cast and room landmarks), with a badge for how many are hidden; next to it sit **Names**, **Markers** (the group's world markers) and the framing. Names keep the same on-screen size at any zoom, each player keeps their own name fixed underneath their dot, and a countdown on several players becomes a single tag with the mechanic name and the seconds. Bosses and adds are a round icon with a ring in their color; identical adds packed together become one icon with the count, units on top of each other move slightly apart (with a thin line to where they really are) and zooming in separates everything. It works for both local combat logs and pulls fetched from Warcraft Logs (using downloaded/cached fight events). On multi-phase bosses the pull list shows the phase each try reached (P2, Int., P3) instead of the first boss's health. In place of the death count, each wipe shows the icon of what set it off (the mechanic tied to the deaths); scattered deaths with no common cause keep the skull.

In phase 2, when two Manifestations of Dread touch (Malevolent Resonance on both targets), the app checks where each target was facing in the 5 seconds before. The log doesn't show the ghost walking, only where it started chasing, but a ghost only walks while its target has their back turned, so looking toward that spot means looking at the ghost. Whoever spent most of that time with their back turned gets the blame: "Anaxxi had their back to their own ghost for 5s of the 5s before it touched Hazuki's". When both were looking, the blame goes to the owner of the ghost the simulation shows walking (at least 3 yd and a quarter of the path; if both walked, the one that walked last); only when neither walked is no one blamed. The replay draws every ghost: the path is simulated (it walks toward its owner while the owner looks away) and adjusted to what the log does show, where the two ghosts met at the collision and where a ghost caught its owner. A list shows how far each one had walked up to that moment; walking isn't always a mistake, since players sometimes move their ghost on purpose.

In the Entombed Sentinels intermission, the app rebuilds everyone's Helical Toxins stacks (the log hides the starting number; it comes from the debuff's tick) and lists every touch with the wrong sum: 3 + 3 = 6 (nobody can clear it anymore), or a 1 + 1 that left two 3s with no partner. For each one it says who walked into whom in the seconds before, who the right partner nearby was, and plays back the positions of everyone with the debuff in the 15 seconds before the touch.

### 🗂️ Tiers

At the top of the sidebar, the tier picker (for example **Midnight · Season 2**) picks what Progress, Tier and the New analysis bosses show (bosses from other tiers sit behind the **N bosses from other tiers** button). A tier joins every raid of the season (Season 2 has The Venomous Abyss, The Tidebound Grotto and The Unbinding of Kith'ix). **Automatic** follows the tier of the latest saved night. Each tier has a badge: **Current**, **Previous** or **PTR** (not released yet). PTR nights get the PTR badge in the sidebar, count only in their tier's Progress while it is on the PTR and leave once the raid launches; the Tier screen of a PTR tier shows the launch date and the bosses. In the night list, a line separates the tiers ([design](designs/raid-tiers.md), in Portuguese).

### 📈 Progress

In the sidebar, **Progress** compares every saved night of a boss: best pull per night, the % of wipes where each mechanic was the trigger (to see whether the mistake is going down) and the **Group metrics** panel, with the same per-boss choice saved from the summary (each metric with the total across the nights and, on hit metrics, the damage taken; players summed across the nights). It only uses the guild raid (pugs can be included). For the **progression** (the wipes before the first kill), the **Progress highlights** panel splits best and worst among players who played at least 30% of the pulls, all per pull and with bars: **Who dies the least** and **Who dies the most** (deaths per pull, with something left, first death and in the best 20% of each night's pulls), **Caused the most wipes** (by a decisive death, a failure on the mechanic that caused the wipe, or a tank who fell before the call), score, avoidable damage taken (tanks excluded), mechanic errors, most time alive, most improved and most worsened and the parse on the kill. Nothing in the highlights counts deaths after the wipe call or in mass wipes. Outside the progression, over every saved night of the boss and only for players with 50 or more pulls, come the DPS **Death severity** (big defensive, healthstone and potion still available when they died) and **Deaths that became the wipe** (one of the first 3 deaths, with the pull ending within 25 s; the top 8, kills excluded); neither counts deaths after the wipe call or those from a mechanic that kills the raid (5 or more deaths within 1.5 s, or a hit that is always a wipe on that boss). The **Players** table shows average score and deaths per pull, sorts by any column and folds away players with fewer than 30% of the pulls. **Reanalyze this boss's nights** redoes the boss's saved analyses when the core changes (in the desktop app, and on the web for Warcraft Logs nights or logs in the open folder). Progress and Tier read the nights once and keep the result: going back to the screen is instant, and it re-reads on its own after a new analysis; the **Refresh** button (↻) reads again whenever you want.

### 🏆 Tier

In the sidebar, in Guild mode, **Tier** shows the whole raid on one screen, mostly as charts ([design](designs/tier-review.md), in Portuguese): the guild's ranking on the realm, the region and the world (Raider.IO); the elapsed time from the first pull to the last kill, the nights, the time in raid nights, the time in combat and the time on the floor between pulls, with the calendar and the weekdays; the **progression timeline** of each boss against the median kill of the chosen group; **Against the other guilds**, with the pulls of each guild in the group that killed the boss, the typical range worldwide (progstats.io) and **our best boss** (**Compare with**: the whole realm, or the guilds that cleared the raid in the region or the world; the choice is remembered); a short card per boss, in kill order (pulls, nights, hours in combat, best % per night, star, nemesis and a meme picked by a rule, with the rule written below); the **Tier awards**, with the top 3 of 16 awards (9 good and 7 bad) over every boss progression added up (each person leads at most one on each side), the **Tier titles**, one title for each player who played the progression, never repeated, from the number they stood out most in (with a joke subtitle; hover to see the reason with the numbers; anyone who played under 10% gets a guest title) ([design](designs/tier-titles.md), in Portuguese), and the tier numbers. With the Warcraft Logs account connected, time and pulls come from every guild report in the raid, and progression nights that are only on Warcraft Logs (the log left the PC or was never analyzed) show up in a notice and outlined on the calendar: **Analyze N nights** analyzes them all at once from Warcraft Logs (it takes a few minutes and uses API points), and they join Tier and Progress; without it, only from the saved nights, and the ranking and the comparison go away. Star, nemesis and awards come from the analyzed nights and only count players who played at least 50% of each boss's progression pulls.

**Share**, at the top of the screen, sends the tier as cards, one per section ([design](designs/tier-share.md), in Portuguese): in the summary, the opening (ranking, times and the timeline), the other guilds, boss by boss, the awards with only 1st place and the titles (with the reason written out); in the full version, also the calendar, the good and the bad awards on separate cards with the top 3, and the tier numbers. **Copy image** and **Save image** take the whole page, with every card one below the other. **Save tier video (WebP)** puts the summary cards, except the titles, together in a video of about 17 s (a tall card scrolls down slowly). On Discord, each card goes in its own message, and the video goes with the first one (with the Discord clip on); with the viewing link on, the message carries the link straight to Tier, and whoever opens it sees the whole screen with the sharer's numbers (the link carries the guild and the Warcraft Logs reports already fetched).

### 🌐 Warcraft Logs

With a Warcraft Logs account, your guild's reports (unlisted ones too) show up in **New analysis**, next to the PC's logs; a link that's not on the list can be pasted at the bottom of the screen. Whatever is in a log on your PC comes from it; only what's missing is downloaded from Warcraft Logs (downloaded events stay on disk, to re-analyze without spending the API). Several people uploaded the same night? The reports become a single analysis, with one copy of each pull.

With the Warcraft Logs account connected, the app finds the night's report on its own: it searches the login's guilds and the reports you uploaded, around the log's time, and keeps the one with the same pulls (boss, difficulty and time). Without a login, or to change it, paste the link in the Warcraft Logs bar (it's saved for that log file; "Remove" stops the app from searching again). Each pull gets a button that opens the report already filtered to the boss and difficulty, with the try number as WCL shows it ("Wipe 13") — it also counts the short pulls the app ignores. The report button doesn't use the API.

### 🎥 Warcraft Recorder

If you record your fights with [Warcraft Recorder](https://warcraftrecorder.com), set the videos folder (**Settings → Warcraft Recorder videos**, or the **Videos** button at the top). Without it, the app tries to detect the folder from the Recorder's config and matches each video to its pull by boss and start time. The pull gets a **▶ Video** button, and every death, trigger and mechanic event gets a **▶** that opens the video 5s before the moment.

**Guild videos (Recorder cloud):** in *Settings → Warcraft Recorder videos*, sign in with the Warcraft Recorder cloud account. The videos the guild uploads become other points of view of each pull: in the player, switch POV and the video keeps going from the same second.

### ⚙️ Settings

Everything the app needs lives in **Settings** (bottom of the sidebar):

- **General:** language, live when WoW opens (the app opens in the tray, already following the raid) and the default death cutoff for new logs. Each row has its control on the right and applies right away.
- **WoW logs:** the WoW logs folder and the in-game combat log (`/combatlog` + Advanced Combat Logging — the app warns you if the open log was recorded without it).
- **Integrations** (optional): Warcraft Logs, Guild (the nights on the guild's site; needs Warcraft Logs), Discord, Warcraft Recorder videos and the "Ask the AI" provider, two per row.
- **About:** version, updates and the boss rules folder (`.yaml` files there replace the built-in rules).

Each card shows its status next to the name (✓ ready, ! missing, ○ off) and a button that says what it does (**Set up**, **Edit**, **How to**); an open card takes the whole row. Switches, like Discord's automatic posts, apply right away; text fields, like the webhook, have a save button.

When a feature depends on an integration that isn't set up yet, it shows a shortcut to the right section.

**Analyze up to N deaths** (top of the screen; the default, 4, is in Settings): after a few deaths the wipe is already decided. Mechanic mistakes, failures, interrupts and the trigger only count up to the N-th death of each wipe (kills have no cutoff); the rest is dimmed. Changing N is instant (0 = count everything).

### 💜 Support Wipe Cause

The heart at the bottom of the sidebar opens the donation page, with Buy me a coffee and Pix (QR code and copy-and-paste code). Donating is optional: nothing in the app is locked behind a donation.

### 🗣️ Languages

The app is in English and Portuguese (Brazil): English by default, Portuguese when the computer is set to Portuguese, and it can be switched in **Settings**, instantly and without losing what's open. The analysis, rule tips, rotation, share cards, Discord messages, AI dossier and tray menu follow the chosen language. Ability, boss and mechanic names stay in English in both, as they come from the game.

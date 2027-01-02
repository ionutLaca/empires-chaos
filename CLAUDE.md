# Empires Chaos: ghid pentru Claude

Joc de strategie 3D în browser (TypeScript, Three.js, Vite), cu singleplayer și multiplayer pe un server Node.js.
Regulile complete ale jocului sunt în `README.md`; citește de acolo doar secțiunea de care ai nevoie.

## Comenzi

| Comandă | Ce face |
|---|---|
| `npm ci` | Instalează dependențele |
| `npm run dev` | Pornește jocul local, cu tot cu camerele de multiplayer |
| `npm run typecheck` | Verifică tipurile |
| `npm test` | Toate testele (durează câteva minute) |
| `npx vitest run tests/sim.test.ts -t "text"` | Doar testele cu textul acela în nume |
| `npm run build` | Tipuri + versiunea finală în `dist/` |
| `npx tsx tests/balance.ts 40` | 40 de meciuri între calculatoare: câte câștigă fiecare civilizație, cu fiecare stil de joc |

## Găsește codul cu Graphify

Repo-ul e indexat în Graphify ca `ionutLaca/empires-chaos`. Dacă ai uneltele Graphify, folosește-le înainte de grep
sau de a citi fișiere întregi (mai ales `src/game/sim.ts` și `src/main.ts`, care sunt mari):

| Întrebare | Unealta |
|---|---|
| Unde e definit ceva? | `graphify_find`, apoi `graphify_node` ca să citești doar funcția aceea |
| Cum funcționează ceva? | `query_graph` |
| Cine apelează funcția? | `graphify_callers` |
| Ce poate strica o schimbare? | `graphify_impact` |
| Ce teste o acoperă? | `graphify_tests_for` |

Indexul se reface după push și arată commitul din `commitSha`. Pentru fișierele schimbate de atunci, citește fișierul
din repo. Pentru texte și cifre exacte, caută cu grep. Dacă Graphify nu e disponibil, folosește tabelul de mai jos.

## Agenți (`.claude/agents/`)

| Agent | Model | Când |
|---|---|---|
| `explorer` | Haiku (rapid) | Întrebări despre cod unde contează doar răspunsul: unde e ceva, cum merge o regulă, cine apelează o funcție. Caută cu Graphify și întoarce `fișier:rând`, fără să umple conversația principală. |
| `reviewer` | Opus | După ce termini o schimbare, înainte de PR: citește diff-ul față de `main` și verifică regulile de mai jos. |
| `balance` | Sonnet | Înainte de PR, dacă schimbarea atinge `src/game/`: ce cifre s-au schimbat și cum se mută victoriile civilizațiilor între `main` și branch (`tests/balance.ts`). Doar raportează; echilibrul îl reglăm doar când cere utilizatorul. |
| `ux` | Opus | Când proiectezi o funcție pe care o vede jucătorul (înainte de cod: unde stă, texte, tastă, telefon) și înainte de PR, dacă schimbarea atinge interfața: pornește jocul, face capturi pe laptop și telefon și spune ce e greu de înțeles sau de folosit. |

Agenții de review (`reviewer`, `balance`, `ux`) se cer în același mesaj, ca să lucreze în paralel; fiecare spune
singur „nu mă privește” dacă schimbarea nu atinge partea lui. Toți au oprite uneltele care modifică fișiere
(`Write`, `Edit`). Bash le rămâne, pentru căutare, `git diff`, meciurile de echilibru și pornirea jocului, cu
instrucțiunea să nu schimbe nimic din repo. Reparațiile, testele și commit-urile rămân în sesiunea principală (un agent
care rulează testele ar ascunde exact detaliile de care ai nevoie când pică ceva).

## Studioul de agenți (Claude Code Game Studios)

Pe lângă agenții de mai sus, în `.claude/` e instalat [Claude Code Game Studios](https://github.com/Donchitos/Claude-Code-Game-Studios)
1.3.0 (licență MIT): 49 de agenți (`game-designer`, `art-director`, `sound-designer`...) și 78 de skill-uri (`/brainstorm`,
`/quick-design`, `/team-combat`, `/perf-profile`...). Setările lui sunt în `project.yaml`.

- **Regulile din acest fișier au prioritate** față de orice spun agenții, skill-urile sau documentele studioului. De
  exemplu, cifrele de joc rămân în `config.ts`, `civs.ts` etc., nu în fișiere JSON.
- Review-ul înainte de PR îl fac tot `reviewer`, `balance` și `ux`.
- Folosește studioul când îl cere utilizatorul sau pentru o funcție mare; pentru schimbări mici nu e nevoie.
- **`/code-review` e aici cel al studioului** (arhitectură, SOLID), nu cel din Claude Code care caută bug-uri. Pentru
  bug-uri folosește agentul `reviewer`.
- **Nu rula `/test-setup`, `/setup-engine` sau `/start`:** testele, CI-ul și motorul există deja, iar `/test-setup` ar
  adăuga un al doilea CI și Playwright.
- Hook-urile lui nu sunt activate, iar setările și regulile lui de stil pentru cod nu sunt instalate, ca să nu schimbe
  felul de lucru de aici. Nu șterge `.claude/hooks/`: skill-urile folosesc `yaml-helper.sh` de acolo. Ce spune
  `docs/WORKFLOW-GUIDE.md` despre hook-uri și `settings.json` nu se aplică aici.
- `/skill-test` și `/skill-improve` sunt incomplete: fișierele lor (`studio-tests/`) nu au fost copiate.

## Unde e fiecare lucru

| Vreau să schimb... | Fișierul |
|---|---|
| Valuri, castel, turnuri, barăci, Castle Wrath, Reinforcements, Victory Monument (cifre) | `src/game/config.ts` (Wrath contra eroilor: `MAX_UNIT_HP` în `civs.ts`) |
| Civilizații, statisticile unităților, vrăjile preoților, specialitatea fiecărui imperiu (cifre) | `src/game/civs.ts` |
| Specialitățile: regula, când se aplică, textele din meniu și de la castel | `src/game/specialties.ts` |
| Aur, prețuri, upgrade-uri (la castel sau la o baracă), ordinea Conscription | `src/game/economy.ts` |
| Eroi: aure, abilități, nivele | `src/game/heroes.ts` |
| Battle Formations | `src/game/formations.ts` |
| Cine bate pe cine | `src/game/counters.ts` |
| Deciziile calculatorului | `src/game/ai.ts` |
| Culoare, unde stau turnurile și barăcile, zidul din spate, pe unde se poate merge | `src/game/map.ts` |
| Mișcare, luptă, ținte, eliminare (logica meciului) | `src/game/sim.ts` |
| Cum se ocolesc unitățile (cine luptă stă pe loc, nimeni nu împinge) | `src/game/steering.ts`; `closeIn`, `findDuel`, `separate` în `sim.ts` |
| Căutarea unităților apropiate / numere aleatoare cu seed | `src/game/spatial.ts`, `src/game/rng.ts` |
| Meniul, panoul lateral, jurnalul, tastele | `src/main.ts`, `index.html`, `src/style.css` |
| Imaginea de fundal a meniului | `src/assets/menu-bg.webp` (referită din `src/style.css`; intră în precache-ul PWA) |
| „Your fortress” din panou: filele castelului și ale barăcilor, magazinul lor | `src/fortress.ts` (ajutoare de HTML: `src/dom.ts`) |
| Pauza și viteza (ritmul la 1x: `PACE` din `config.ts`) | `src/match.ts` |
| Ecranul de statistici / iconițele „i” | `src/stats.ts`, `src/infoTip.ts` |
| Scena 3D / camera: cât de sus urcă (`MAX_DIST`) și până unde se duce (`PAN_RADIUS`) | `src/render3d/Renderer3D.ts` / `src/render3d/camera.ts` |
| Pădurea din jurul hărții și culoarea în care se pierde | `FOREST` din `src/render3d/materials.ts`, `OUTSKIRTS` din `terrain.ts` |
| De la ce înălțime iau soldații culoarea jucătorului | `TINT` din `src/render3d/models/eye.ts` |
| Strălucire, culori, vignetă (postprocessing) | `src/render3d/effects.ts` (`glowColor` pentru efecte care strălucesc) |
| Muzica (partitura / redarea) și efectele sonore | `src/audio/score.ts`, `music.ts`, `sfx.ts` (ce eveniment ce sunet), `synth.ts` (instrumentele), `audio.ts` (volume) |
| Fereastra Settings / jocul offline și instalabil | `src/settings.ts`, `src/pwa.ts`, `offlineApp()` în `vite.config.ts`, iconițele în `public/icons/` |
| Panoul de debug (`?debug`) | `src/debug/debugPanel.ts` (comenzile `debug*` din `sim.ts`) |
| Cum arată terenul, cetățile, unitățile, monumentul | `src/render3d/terrain.ts`, `castles.ts`, `units.ts`, `monument.ts` |
| Modelele 3D: fișierele, autorii, licența / descărcarea și desenarea lor | `art/` / `src/render3d/models/` (de unde începi: `library.ts`) |
| Mersul, atacul și căderea unităților / distanța dintre ele pe ecran | `src/render3d/models/army.ts` / `src/render3d/spacing.ts` |
| Clădirile fiecărui imperiu în forma simplă (castel, turn, baracă, zid) | `src/render3d/architecture.ts` |
| Clădirile care se apasă pe hartă și inelul lor | `src/render3d/buildingPicker.ts` |
| Efectele abilităților / ale vrăjilor preoților / textul de pe iarbă (oprit) | `src/render3d/heroFx.ts`, `wrath.ts` / `spellFx.ts` / `prank.ts` |
| Ajutoare 3D: culori, geometrii, coordonate | `src/render3d/materials.ts`, `coords.ts` |
| Mesajele dintre browser și server | `src/net/protocol.ts` |
| Multiplayer în browser | `src/net/client.ts`, `src/net/netMatch.ts` |
| Camere, limite, pornirea meciului pe server | `server/rooms.ts` |
| HTTP, antete de securitate / pornirea serverului | `server/app.ts`, `server/index.ts` |
| Încărcarea serverului / comprimarea fișierelor | `server/load.ts`, `server/compress.ts`, `scripts/compress-dist.ts` |
| Publicarea: GitHub Pages / Render | `.github/workflows/deploy.yml`, `render.yaml` |
| Versiunea de Node (Render și GitHub Actions) | `.node-version`, odată cu `@types/node` din `package.json` |
| Agenții Claude Code (`explorer`, `reviewer`, `balance`, `ux`) | `.claude/agents/` (câte un fișier `.md` pe agent) |
| Teste: simulare / lupta corp la corp / preoți / specialități / ritm / camera / multiplayer / securitate / sunet și debug / modele 3D / interfață (meniu, panou, ferestre, într-o pagină simulată) / echilibru | `tests/sim.test.ts`, `steering.test.ts`, `priests.test.ts`, `specialties.test.ts`, `match.test.ts`, `camera.test.ts`, `multiplayer.test.ts`, `security.test.ts`, `audio.test.ts`, `models.test.ts`, `ui.test.ts`, `balance.ts` |
| Studioul de agenți: agenți, skill-uri, scripturi / setări / ghid | `.claude/` / `project.yaml` / `docs/WORKFLOW-GUIDE.md` |
| Jocul pe o pagină (pentru studio) / în ce etapă e proiectul | `design/game-brief.md` / `production/project-stage-report.md` |
| Verificările de pe PR (teste, typecheck, build) | `.github/workflows/ci.yml` |

## Reguli care nu se văd ușor din cod

- **`src/game/` nu conține grafică și nu folosește DOM-ul.** Aceeași simulare rulează în browser, pe server și în teste.
- **În simulare, numerele aleatoare vin din `Rng`**, nu din `Math.random()`, ca meciurile să se poată repeta.
- **Serverul are autoritatea în multiplayer.** Browserul trimite doar comenzi; tot ce vine de la el se verifică pe server.
- **Stare nouă în simulare?** Dacă o vede jucătorul, trebuie trimisă și în `src/net/protocol.ts`, altfel merge doar în
  singleplayer. Dacă ecranul o arată doar jucătorului ei, scoate-o pentru ceilalți în `snapshotFor()`, tot acolo.
- **Ai schimbat mesajele sau `UNIT_KINDS`?** Crește `MP_VERSION` din `src/net/protocol.ts`: cine are pagina deschisă
  dinainte de publicare e rugat s-o reîncarce, în loc să vadă alte unități decât cele trimise de server.
- **Calculatorul nu trișează:** același aur, aceleași prețuri, aceleași unități ca jucătorul.
- **Castle Wrath și Reinforcements sunt gratuite**, cu reîncărcare de 120 s și 60 s.
- **O cetate se cucerește pe rând, pe oricare culoar:** ambele turnuri, apoi baraca dintre ele, apoi castelul (cerută de
  utilizator; `attackable()` din `sim.ts`). O baracă reclădită apără din nou castelul.
- **O baracă distrusă** (reguli cerute de utilizator; `BARRACKS` din `config.ts`) trimite valuri mai rar, nu primește eroul
  și nu vinde nimic: se poate doar reclădi, scump și în timp, chiar și cu inamici lângă ea. Cine ajunge pe culoarul ei de pe
  altul rămâne pe el (`stayOnRuinedLane()` din `sim.ts`).
- **Tier-ul și Conscription sunt ale fiecărei barăci** (`player.barracks[].levels`) și contează doar pe culoarul ei;
  restul upgrade-urilor sunt ale castelului (`player.levels`). În comenzi, `lane` e baza spre care duce culoarul, nu 0–2.
- **Fiecare imperiu e cel mai bun la alt stil** (cerut de utilizator): romanii la apărare, egiptenii la economie, vikingii
  la atac, dacii la echilibru, printr-o specialitate legată de upgrade-urile de la castel (`specialties.ts`). Toate cele patru
  stiluri trebuie să poată câștiga, iar calculatorul își ia stilul la întâmplare, nu mereu pe cel la care e bun imperiul lui
  (de aceea imperiile se împart cu altă sămânță decât stilurile: `pickCivs()` din `civs.ts`). Orice
  schimbare de cifre se judecă pe tabelul imperiu × stil din `tests/balance.ts`.
- **Mai mulți jucători pot alege aceeași civilizație** în multiplayer.
- **După un meci de multiplayer, camera redevine lobby** (`Room.reopen()` din `server/rooms.ts`), pentru revanșă: `room.sim` e
  `null`, iar cine e încă pe ecranul de final are `results: true`. Nu e „aici” (`isHere()`) până apasă **Rematch**: nu poate
  porni, nu primește stări, iar dacă meciul pornește fără el, îi joacă AI-ul.
- **Jocul nu se descarcă de pe Render** (planul gratuit are 5 GB pe lună): acolo, `server/app.ts` trimite orice pagină și
  orice fișier spre GitHub Pages; rămân doar camerele, `/health` și un `/sw.js` care șterge jocul păstrat în browser de la
  vizitele vechi. Local, `npm start` servește tot jocul.
- **Modelele 3D nu intră în service worker**, că s-ar descărca și la cine le-a oprit din Settings.
- **Mărimea și distanța dintre unități pe ecran nu schimbă simularea.** Razele și vitezele din `civs.ts` țin de echilibru.
- **`art/` are altă licență decât codul** (CC BY-SA 3.0): orice model adăugat sau schimbat se trece în `art/LICENSE.md` și,
  dacă are alt autor, și la Credits (`index.html`).
- **Atlanteans e doar pentru teste** (`?test` în adresă); nu apare în meniu.
- **Sunetul e sintetizat, fără fișiere audio**, iar jocul e păstrat offline de service worker: orice fișier nou din
  build intră în descărcarea tuturor jucătorilor. Ce nu trebuie la toți (ca panoul de debug) se încarcă cu `import()` și are
  numele `debug-*`, pe care service worker-ul îl lasă deoparte.

## Limbă și stil

- Textele din joc: **engleză**. Comentariile și `README.md`: **română**, cu diacritice.
- Cifrele de joc stau în constante cu nume (`config.ts`, `economy.ts`, `heroes.ts`), nu împrăștiate prin cod.

## Înainte să termini o schimbare

1. `npm run typecheck` și `npm test` trec. Pentru o regulă nouă, adaugă un test în `tests/`. Pe PR le rulează și
   GitHub (`.github/workflows/ci.yml`: „Teste”, „Typecheck și build”); un PR primește merge doar cu ele verzi.
2. Dacă s-a schimbat o regulă, un preț sau o tastă, actualizează `README.md` în același PR.
3. Dacă ai adăugat, mutat sau șters un fișier, actualizează tabelul de mai sus și „Structura codului” din `README.md`.
4. `git fetch origin main`, apoi cere review în paralel agenților `reviewer`, `balance` și `ux`. Repară ce găsesc
   (o problemă de echilibru o spui utilizatorului, nu o reglezi singur) și rulează din nou `npm run typecheck` și
   `npm test`.
5. Lucrează pe un branch și deschide un PR: fiecare push pe `main` publică jocul.

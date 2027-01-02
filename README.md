# Empires Chaos

Joc de strategie 3D în browser, inspirat de harta custom *Survival Chaos* din Warcraft 3.
Patru imperii istorice, așezate în cruce (câte unul la mijlocul fiecărei laturi a hărții), își trimit automat armatele pe culoare.
Jocul este în limba engleză.
Ultimul castel rămas în picioare câștigă.

## Cum rulezi jocul

Ai nevoie de [Node.js](https://nodejs.org/) 22.12 sau mai nou. Serverul și verificările din GitHub folosesc versiunea
din `.node-version`.

```bash
npm install
npm run dev
```

Apoi deschide adresa afișată în terminal (de obicei http://localhost:5173).

Alte comenzi:

| Comandă | Ce face |
|---|---|
| `npm run build` | Verifică tipurile, creează versiunea finală în `dist/` și o comprimă dinainte (`.br`, `.gz`), ca serverul să nu mai comprime nimic cât rulează meciuri |
| `npm start` | Pornește serverul de producție: jocul din `dist/` + camerele de multiplayer, pe portul 8787 (sau `PORT`). Pe Render rulează doar camerele |
| `npm test` | Rulează testele simulării, ale interfeței și ale serverului de multiplayer |
| `npx tsx tests/balance.ts 40` | Simulează 40 de meciuri între 4 calculatoare și arată câte victorii are fiecare civilizație, cu fiecare stil de joc (meciurile se împart pe nucleele procesorului) |

## Joacă online

După ce activezi GitHub Pages (Settings → Pages → Source: **GitHub Actions**), jocul se publică automat
la fiecare push pe `main`, la adresa https://ionutlaca.github.io/empires-chaos/

Înainte de asta, fiecare PR trece prin verificările din `.github/workflows/ci.yml`: testele, tipurile și build-ul,
în paralel. Rezultatul apare pe pagina PR-ului; un PR roșu nu se unește cu `main`.

## Multiplayer

Din meniu, **Play with friends**: unul dintre jucători apasă **Create room** și primește un cod de cameră (un UUID, de
forma `45c290f8-a055-4191-8a0b-c0f22148bca4`). Ceilalți îl lipesc la **Join room**, sau deschid direct linkul de la
**Copy link** (`...?room=<cod>`). În cameră sunt 4 locuri (North, East, South, West); fiecare își alege civilizația
(mai mulți jucători pot alege aceeași civilizație: primesc culori diferite și un număr, de ex. „Romans II”), iar cine a creat camera (★) pornește meciul. Locurile rămase goale le joacă
calculatorul, cu civilizațiile pe care nu le-a ales nimeni.

Fiecare își vede cetatea în prim plan, oriunde ar fi pe hartă (vezi [Camera](#camera)): camera stă în spatele
castelului lui, cu fața spre centru. Harta fiind rotită altfel pentru fiecare, barăcile (și culoarele lor) se numesc
**Left / Middle / Right**, cum se văd din castelul tău, nu după direcțiile de pe busolă.

În timpul meciului nu există pauză și viteză (meciul e comun). Dacă cineva închide pagina sau pierde conexiunea,
calculatorul îi preia imperiul până revine: intră din nou în aceeași cameră (același browser) și își primește
imperiul înapoi. Un meci se închide după 2 minute fără niciun om conectat.

**Revanșa:** după meci, camera rămâne deschisă, cu același cod. Fiecare se uită la statistici cât vrea, apoi **Rematch** îl
duce înapoi în cameră, cu imperiul ales data trecută (îl poate schimba). Pe ecranul de final scrie cine așteaptă deja acolo.
Pornește gazda (★), iar cât ea e încă la rezultate, rolul trece la primul venit. Dacă meciul pornește fără cineva,
calculatorul joacă pentru el până apasă **Join the rematch**. **Main menu** scoate din cameră; cui i-a căzut conexiunea i se
păstrează locul 2 minute. Cine e eliminat înainte de final privește până la capăt (**Keep watching**); dacă au căzut
castelele tuturor oamenilor, oricare poate cere revanșa imediat, iar meciul rămas între calculatoare se oprește.

### Cum funcționează

- **Serverul rulează meciul** (`server/rooms.ts`, cu aceeași simulare din `src/game/`). Browserele trimit doar comenzi
  („cumpără Trade Routes”), iar serverul le trimite starea meciului de 9 ori pe secundă, prin WebSocket (în binar, ca să consume puțin trafic).
  Așa toți văd același meci, nimeni nu poate trișa din browser, iar meciul merge mai departe dacă cineva iese.
- **Browserul** (`src/net/netMatch.ts`) păstrează o copie a simulării pe care o umple cu stările primite și
  desenează unitățile între ultimele două stări (cu 0,16 s întârziere), ca mișcarea să fie lină.
- Am ales un server WebSocket mic în loc de WebRTC (conexiuni directe între browsere) pentru că WebRTC tot are nevoie
  de un server care să pună jucătorii în legătură, nu merge în unele rețele fără încă un server (TURN), iar un
  jucător ar trebui să fie „gazda” care rulează meciul (dacă iese el, se termină meciul pentru toți).

### Serverul pe Render

Jocul de pe GitHub Pages e doar un site static, iar camerele au nevoie de un server Node.js. Îl ținem pe
[Render](https://render.com), pe planul gratuit; configurația e în `render.yaml`. Build-ul de pe GitHub Pages se
conectează la `wss://empires-chaos.onrender.com/mp`.

Prima dată (o singură dată):
1. Contul pe render.com (se poate cu „Sign in with GitHub”) și acces la repo-ul `empires-chaos`.
2. **New → Blueprint**, alegi repo-ul, apoi **Apply**. Render citește `render.yaml`, construiește și pornește serverul.
   Apoi la fiecare push pe `main` se actualizează singur.
3. Verifici adresa serviciului din Render. Dacă e alta decât `https://empires-chaos.onrender.com` (numele era luat),
   în GitHub: Settings → Secrets and variables → Actions → Variables → **New repository variable**,
   `MP_SERVER_URL` = `wss://<numele-tău>.onrender.com/mp`, apoi Actions → „Deploy pe GitHub Pages” → **Run workflow**.

Pe planul gratuit serverul „adoarme” după 15 minute fără jucători; primul care apasă Create / Join îl trezește
(durează cam un minut, jocul arată „Waking up the multiplayer server…”). Pe Render sunt doar camerele: cine deschide
adresa serverului într-un browser ajunge pe GitHub Pages, cu tot cu codul camerei din link. Altfel, oricine ar putea
consuma traficul planului gratuit (5 GB pe lună) descărcând fișierele jocului. Cine și-a instalat jocul de la adresa de
pe Render îl instalează din nou de pe GitHub Pages, ca să meargă și offline.

Dacă o publicare schimbă mesajele dintre pagină și server, cine avea jocul deschis dinainte vede la multiplayer „The
game was just updated. Reload the page or close and reopen the app.” (aplicația de pe telefon n-are buton de
reîncărcare). Versiunea mesajelor e `MP_VERSION` din `src/net/protocol.ts`.

Local, `npm run dev` pornește și camerele, în același proces cu Vite, ca să poți testa multiplayer-ul cu două
ferestre de browser.

### Securitate

Am urmat recomandările OWASP (Top 10, ASVS nivelul 1 și fișele pentru WebSocket, antete HTTP și atacuri de
supraîncărcare). Regula de bază: **orice vine din browser e nesigur**. Testele din `tests/security.test.ts` trimit
exact ce ar trimite cineva rău-intenționat și verifică că serverul rămâne în picioare.

- **Trișatul în multiplayer**: serverul rulează meciul și verifică fiecare comandă (aur, cooldown, nivel maxim).
  Mesajele cu civilizații, upgrade-uri sau culoare inventate sunt ignorate. Numele jucătorilor sunt curățate
  (fără `<`, `>`, caractere de control sau invizibile) și afișate ca text. Reîncărcările și experiența eroilor le
  primește doar browserul jucătorului lor, iar ce formație au ales ceilalți se trimite abia după ce au ales toți
  (`snapshotFor()` din `src/net/protocol.ts`).
- **O eroare nu oprește tot serverul**: un link stricat primește `400`, un mesaj neprevăzut e ignorat, unul prea lung
  sau stricat închide doar conexiunea lui, iar dacă simularea unei camere dă de o eroare, se închide doar camera aceea
  (jucătorii văd un mesaj), celelalte merg mai departe.
- **Limite** (în `server/rooms.ts`, se pot schimba din variabilele de mediu de pe Render):

  | Limită | Implicit | Variabila |
  |---|---|---|
  | Meciuri care rulează deodată | câte încap pe procesor: 2 pe planul gratuit Render | `MAX_GAMES` |
  | Camere în total (și cele din lobby) | 20 | `MAX_ROOMS` |
  | Conexiuni în total | 100 | `MAX_CONNECTIONS` |
  | Conexiuni de la aceeași adresă IP | 8 | `MAX_CONNECTIONS_PER_IP` |
  | Camere deschise de aceeași adresă IP | 3 | `MAX_ROOMS_PER_IP` |
  | Meciuri pornite de aceeași adresă IP, deodată | 1 | `MAX_GAMES_PER_IP` |
  | Intrări în camere pe minut, de la aceeași adresă IP | 40 | – |
  | Mesaje pe secundă de la un browser | 20 (peste 100, conexiunea se închide) | – |

  Cine nu mai citește ce-i trimite serverul (peste 1 MB în așteptare) e deconectat, ca să nu-i umple memoria; poate
  reveni în meci. O conexiune are un singur loc într-o cameră. Cererile WebSocket pe altă adresă decât `/mp` sunt refuzate.

  Pe Render, adresa IP vine din antetul `CF-Connecting-IP`, pus de Cloudflare, prin care trec toate cererile. În spatele
  altui proxy vine din `X-Forwarded-For`, pe care cine scrie singur cereri îl poate falsifica.
- **Meciurile care rulează au prioritate** (`server/load.ts`): fiecare meci rulează pe server o simulare întreagă.
  Planul gratuit Render dă serverului 0,15 dintr-un procesor, iar un meci de 4 folosește până la ~0,06 spre final,
  deci încap două. Serverul nu mai deschide camere noi și nu mai pornește meciuri când:
  - rulează deja atâtea meciuri câte încap pe procesorul lui (`MAX_GAMES`; implicit îl calculează singur din
    procesorul primit, deci pe un plan mai mare crește singur), sau
  - măsoară că e încărcat: în ultimele ~10 secunde a folosit peste 75% din procesorul primit, ori bucla meciurilor
    a început să întârzie.

  Cine e refuzat vede „The server is busy…” și poate juca singleplayer între timp; o cameră deja deschisă rămâne
  deschisă și poate porni mai târziu. Cine revine într-un meci început intră mereu. `/health` arată încărcarea:
  `ok, 3 rooms, 1/2 games, cpu 40%`.
- **Doar de pe site-urile noastre**: serverul acceptă conexiuni din browser doar de pe pagina servită de el,
  de pe localhost și de pe `https://ionutlaca.github.io` (variabila `ALLOWED_ORIGINS`, separate prin virgulă).
- **Antete de securitate** (`server/app.ts`): Content-Security-Policy (pagina rulează doar scripturile ei, deci un
  cod strecurat în pagină nu pornește), interzis în iframe pe alte site-uri, `nosniff`, HSTS. GitHub Pages nu poate
  trimite antete, așa că build-ul pentru Pages pune politica direct în pagină (`vite.config.ts`).
- **Dependențe**: Dependabot (`.github/dependabot.yml`) deschide PR-uri când apar versiuni noi ale pachetelor npm
  și ale acțiunilor din GitHub Actions. `overrides` din `package.json` cere o versiune reparată de `glob` pentru
  `workbox-build`, care încă o folosește pe cea veche; se poate scoate când trece și el la una nouă.

Singleplayer-ul rulează în întregime în browser, deci acolo oricine își poate schimba aurul; își strică doar
propriul joc. Dacă vom avea vreodată clasament, se numără doar meciurile rulate de server.

## Cum se joacă

- Alegi o civilizație; celelalte trei sunt controlate de calculator.
- Din fiecare castel pleacă 3 culoare: două pe marginile hărții, prin colțuri (spre vecini), și unul prin centru
  (spre baza opusă). La fiecare 18 secunde, din **baraca** fiecărui culoar iese un val de unități.
- Fiecare castel stă într-o **cetate**. Pe fiecare culoar care pleacă din ea stau **2 turnuri de apărare** (6 pe cetate),
  de o parte și de alta a culoarului, iar între ele, pe mijlocul lui, **baraca** (3 pe cetate); se trece pe lângă ea,
  prin stânga sau prin dreapta. Zid are doar în spatele castelului, pe partea fără culoar: nu se poate dărâma și nu se
  poate trece prin el.
- **Clădirile tale se apasă**, pe hartă sau în panou (vezi „Cetatea ta”): castelul vinde upgrade-uri pentru toată armata,
  iar o baracă, unități doar pentru culoarul ei.
- **O cetate se cucerește pe rând, pe oricare culoar: întâi cele două turnuri ale lui, apoi baraca dintre ele, apoi
  castelul.** O clădire încă apărată nu poate fi atacată. Dacă jucătorul reclădește baraca, castelul e din nou apărat
  (afară de cazul în care și alt culoar e cucerit).
- Castelul și turnurile se apără singure, trăgând în cea mai apropiată unitate inamică (castelul cu pietre, turnurile cu săgeți).
  Barăcile nu trag.
- Când un castel cade, barăcile lui se prăbușesc odată cu el, dar turnurile lui care mai stau în picioare rămân: trag mai departe (dar nu se mai repară),
  iar ceilalți jucători le pot dărâma pentru aur (recompensa obișnuită pentru un turn).
- **Unitățile nu calcă pe iarbă:** merg doar pe culoare, prin piața din centru și pe terenul din jurul cetăților.
  Un inamic aflat pe alt culoar, peste iarbă, e ignorat (dacă nu e deja în raza de tragere a arcașilor).
- Valurile cresc puțin cu timpul; diferența dintre imperii o fac upgrade-urile cumpărate cu aur.
- Când un castel cade, armata lui (și eroii) rămâne pe hartă și luptă mai departe
  până moare, la fel ca turnurile rămase; jucătorul eliminat nu mai primește valuri noi și nici aur. Unitățile care mergeau spre castelul căzut
  pornesc spre următorul inamic.
- Pe un culoar de pe margine spre o bază distrusă, unitățile trec prin ea și merg mai departe pe margine, în același sens,
  până la primul inamic (ruta lungă). Astfel, și când rămân doar două castele vecine, fiecare atacă pe toate cele 3 culoare.
- **Se poate câștiga în mai multe feluri:** atacând devreme (Forged Weapons, Conscription), apărându-te și contraatacând
  când ceilalți sunt slăbiți (Fortify Castle, Tempered Armor) sau strângând întâi aur, ca apoi să cumperi mai mult decât
  toți (Trade Routes). Fiecare imperiu e cel mai bun la alt fel de a juca, iar dacii la un amestec din toate (vezi „Specialitățile”).
- La viteza 1x, jocul merge la 60% din ceas, ca mersul și loviturile să se vadă calm: 3 secunde de joc țin 5 secunde
  adevărate. Toate secundele de aici, din panou și de pe butoane sunt secunde de joc.
- Un singur nivel de dificultate: toți jucătorii, inclusiv calculatorul, au exact statisticile civilizației lor (x1),
  fără bonusuri ascunse. Singura excepție e civilizația de test (Atlanteans).

### Cetatea ta: castelul și barăcile

Apeși castelul sau o baracă **pe hartă**, fila ei din panou ori tasta ei (**X** = castelul, **C / V / B** = barăcile din
stânga, din mijloc și din dreapta), iar panoul arată ce se cumpără acolo. Pe hartă, clădirea aleasă are un inel alb.
La primul meci, un text de pe hartă îți spune asta, iar după ce alegi o clădire, altul îți spune cum ajungi cu camera la
lupte și, de acolo, cum te întorci la castel; dispar după ce ai făcut-o o dată.

| Clădirea | Ce cumperi la ea | Pentru cine |
|---|---|---|
| Castelul | Forged Weapons, Tempered Armor, Fortify Castle, Trade Routes | toată armata și toată cetatea |
| O baracă | Upgrade Barracks (tier), Conscription, cei doi eroi; dacă e distrusă, doar reclădirea ei | doar culoarul ei |

Barăcile pot fi atacate, dar abia după ce au căzut ambele turnuri de lângă ele:

- O baracă are **1500 de viață** și 4 armură. Cine o dărâmă primește **100 de aur** și poate ataca apoi castelul.
- **O baracă distrusă trimite valuri mai rar:** pe culoarul ei pleacă doar unul din trei, din castel, cu tot ce s-a
  cumpărat la ea. Reinforcements trimite și acolo, ca pe celelalte culoare.
- **Eroii nu pot fi trimiși pe culoarul ei.** La o baracă distrusă poți face un singur lucru: s-o **reclădești**, cu
  **800 de aur**, în **45 de secunde**. Se poate și cu inamici lângă ruine, iar ei n-o pot opri, dar până e gata castelul
  rămâne descoperit. Revine cu toată viața, păstrează tier-ul și soldații cumpărați la ea și apără din nou castelul.
  Cât se lucrează, prin șantier nu se trece: cine lupta pe ruine iese la pas, iar ceilalți îl ocolesc.
- **Unitățile tale de pe alt culoar care ajung pe cel cu baraca distrusă** (urmărind inamici, din gura lui încolo) rămân pe
  el și merg până la capătul lui, nu se întoarc pe drumul lor; soldații ies pentru asta și din formație.
- Cât timp sunt inamici chiar lângă castelul tău (la mai puțin de 230 de unități), valurile nu mai ies prin fața barăcilor,
  ci se adună în curte, lângă castel, și apără cetatea înainte să plece.
- Cifrele sunt în `src/game/config.ts` (`BARRACKS`, `BASE`).

### Cum gândesc unitățile

În ordinea priorităților:

1. **Cel mai apropiat inamic** pe care îl vede și la care poate ajunge pe culoare (o unitate sau o clădire care poate fi
   atacată acum): merge la el și îl atacă. Dacă mai mulți inamici sunt în rază, îl alege tot pe cel mai apropiat;
   luptătorii corp la corp caută unul lângă care au loc (vezi „Cum se așază în luptă”).
2. Dacă urmărea deja pe cineva care nu a fugit prea departe, **continuă urmărirea**.
3. Altfel **merge pe culoarul pe care a ieșit** și atacă primul inamic care îi iese în cale.

- **Schimbarea culoarului:** dacă urmărirea unui inamic duce o unitate pe alt culoar (de exemplu, unitățile de sus
  și din stânga urmăresc un inamic care atacă castelul din dreapta), ea rămâne acolo și continuă lupta pe culoarul
  unde a ajuns, spre cea mai apropiată bază inamică. Nu se mai întoarce pe culoarul ei.
- **Culoarul din mijloc după ce cade baza opusă:** din centru, valurile o iau pe rând, un val la stânga, următorul
  la dreapta. Regula cu cel mai apropiat inamic rămâne valabilă.
- **Excepție:** mașinile de asediu trag întâi în clădiri (turnurile, apoi baraca, apoi castelul), dacă au una în rază.
- **Preoții care vindecă** (dacii și egiptenii) stau în spate, ca arcașii, dar nu atacă; vezi „Preoții”.
- **În cetatea inamică**, o unitate vede toate clădirile care pot fi atacate, oricât de departe ar fi: nu stă degeaba
  lângă un castel încă apărat.

### Cum se așază în luptă

Nimeni nu împinge pe nimeni: cine a ajuns la inamic stă pe loc și luptă, iar cine vine după el îl ocolește.

- **Unu la unu:** un luptător corp la corp preferă un inamic cu care nu se bate încă nimeni, sau pe cel care îl atacă pe el,
  și rămâne la el până cade unul dintre ei.
- **Când sunt mai mulți**, îl înconjoară: cei care vin caută un loc liber pe lângă ceilalți, până în spatele inamicului.
  Fiecare ocolește până la capăt pe partea pe care a pornit, ca să nu se plimbe înainte și înapoi.
- **Când nu mai e loc**, așteaptă la rând în spatele celor care luptă, fără să se îngrămădească. Când cade unul din
  față, următorul îi ia locul. Cine are un inamic chiar lângă el nu așteaptă: se bate cu acela, oricâți ar fi deja pe el.
- **Arcașii, preoții și mașinile de asediu** se opresc fiecare pe locul lui, de unde au inamicul în rază. În înghesuială,
  dacă nu găsesc loc liber în vreo secundă, se mulțumesc cu unul mai strâns și trag de acolo. Printre ei trece oricine din
  armata lor, inclusiv călăreții și eroul, fără să-i mute.
- **Eroii** au întâietate: soldații care așteaptă le fac loc.
- Doi soldați aliați care vin unul spre altul se feresc fiecare spre dreapta lui.
- Regulile sunt în `src/game/sim.ts` (`closeIn`, `findDuel`) și `src/game/steering.ts`. Nu e folosit un motor de fizică: acela
  tocmai asta ar face, ar împinge corpurile unul din altul.

### Counter-e (cine bate pe cine)

Fiecare unitate are o clasă: infanterie, arcaș, preot, cavalerie sau asediu. Daunele se înmulțesc după tabelul de mai jos
(rândul = cine atacă, coloana = cine e lovit):

| Atacator \ Țintă | Infantry | Archer | Priest | Cavalry | Siege |
|---|---|---|---|---|---|
| **Infantry** | 1 | 0,75 | 1 | **1,5** | 1 |
| **Archer** | **1,5** | 1 | 1 | 0,75 | 0,5 |
| **Priest** | 1 | 1 | 1 | 1 | 0,5 |
| **Cavalry** | 0,75 | **1,5** | **1,5** | 1 | **1,5** |
| **Siege** | 1,25 | 1,25 | 1,25 | 0,5 | 1 |

Pe scurt: infanteria bate cavaleria, cavaleria bate arcașii, arcașii bat infanteria.
Mașinile de asediu distrug castele (daune x5 clădirilor), dar cavaleria le prinde ușor, iar săgețile le fac puțin rău.
Preoții nu bat pe nimeni anume, iar cavaleria îi prinde ușor, ca pe arcași.
Deocamdată e o versiune de bază; mai târziu vom adăuga tipuri de armură (light / heavy) și sulițași / spadasini.

### Preoții

Fiecare imperiu are preotul lui: câte unul pe culoar, la fiecare val (deci și la Reinforcements), în spatele soldaților.
Conscription mai aduce câte unul la fiecare tier al barăcii. La fiecare 5 secunde, preotul își folosește vraja, alta
la fiecare imperiu, după ce făceau preoții lui în istorie: unii vindecă puțin, alții atacă.

| Preot | Vraja | Ce face | De unde vine |
|---|---|---|---|
| Haruspex (Romans) | Jupiter's Lightning | Fulger: 15 daune unui inamic, apoi **sare** la încă 2 din apropiere, de fiecare dată cu 30% mai slab | Haruspicii etrusci însoțeau armata și tălmăceau fulgerele ([Ammianus Marcellinus](https://cts.perseids.org/read/latinLit/stoa0023/stoa001/perseus-eng2/23.5.10-23.5.13)). Când Roma era asediată, în 408, niște etrusci au spus că pot alunga dușmanii cu tunete și fulgere ([Zosimus](https://www.livius.org/sources/content/zosimus/zosimus-new-history-5/zosimus-new-history-5.41/)) |
| Gothi (Vikings) | Hailstorm | Grindină **peste un grup**: 8 daune pentru cel mult 4 inamici aflați aproape unul de altul | În saga, jertfa jarlului Haakon aduce o furtună cu grindină peste dușmani, la Hjörungavágr ([Þorgerðr Hölgabrúðr și Irpa](https://en.wikipedia.org/wiki/%C3%9Eorger%C3%B0r_H%C3%B6lgabr%C3%BA%C3%B0r_and_Irpa)). Preoții-căpetenii apar și pe pietrele cu rune ([Glavendrup](https://wikiwand.com/en/articles/Glavendrup_stone)) |
| Priest of Zalmoxis (Dacians) | Healing Charm | **Vindecă** 16 viață celui mai rănit aliat din apropiere | Vindecătorii lui Zalmoxis lecuiau cu o plantă și un descântec ([Platon, „Charmides”](https://atlas.perseus.tufts.edu/library/passage/urn:cts:greekLit:tlg0059.tlg018.perseus-eng2:153-157/text/)) |
| Priest of Sekhmet (Egyptians) | Sekhmet's Mercy | **Vindecă** până la 4 aliați răniți din apropiere, pe fiecare câte 9 viață | Papirusurile medicale îi numesc printre vindecători pe preoții zeiței Sekhmet ([Edwin Smith, Ebers](https://press.rebus.community/historyoftech/chapter/ancient-egyptian-medicine/)) |

- Preoții care vindecă nu atacă. Aleg întâi pe cel mai rănit (cât la sută din viață i-a rămas) și nu irosesc vraja pe o
  rană mai mică decât ea. Pot vindeca și eroul, dar nu mașinile de asediu și nici pe ei înșiși.
- Vrăjile de atac devin mai puternice cu Forged Weapons, ca orice atac. Clădirile abia le zgârie, ca săgețile, dar
  aruncate peste o clădire (turn, baracă sau castel), îi ating și pe apărătorii de lângă ea.
- Cifrele sunt în `src/game/civs.ts`; textele din joc („i” din meniu, din magazin și de la „Controls and counters”, în
  timpul meciului) se scriu singure din ele.

### Economia

- Începi cu **200 de aur** și primești **3 aur pe secundă**.
- Fiecare unitate inamică ucisă (de unitățile sau de castelul tău) aduce aur: 5–6 pentru soldați, arcași și preoți,
  12 pentru unitățile grele, 15 pentru mașinile de asediu. Un turn distrus aduce 80, o baracă 100, un castel 250.
- Aurul se cheltuie la clădirile tale (vezi „Cetatea ta”).

La **castel**, pentru tot imperiul:

| Upgrade | Efect | Cost | Nivel maxim |
|---|---|---|---|
| Forged Weapons | +10% daune pentru toate unitățile tale (și cele deja pe hartă) | 100 + 70 × nivel | 10 |
| Tempered Armor | +1 armură pentru toate unitățile tale (și cele deja pe hartă) | 100 + 70 × nivel | 10 |
| Fortify Castle | +25% viață pentru castel, turnuri și barăci (se și repară cu atât), +20% daune pentru castel și turnuri; castelul își reface 4 viață pe secundă, turnurile și barăcile câte 2, pe nivel; soldații și eroul tău iau cu 6% mai puține daune cât luptă lângă cetatea ta (în zona Castle Wrath) | 100 + 70 × nivel | 5 |
| Trade Routes | +1,5 aur pe secundă | 120 + 90 × nivel | 5 |

Fiecare imperiu mai primește ceva, doar el, de la upgrade-urile de mai sus (vezi „Specialitățile”).

La **fiecare baracă**, doar pentru culoarul ei (barăcile se îmbunătățesc separat):

| Upgrade | Efect | Cost | Nivel maxim |
|---|---|---|---|
| Upgrade Barracks | Tier 2: o unitate grea la fiecare val. Tier 3: și o mașină de asediu, plus încă o unitate grea | 150, apoi 350 | Tier 3 |
| Conscription | +1 unitate la fiecare val, într-o ordine fixă (vezi mai jos) | prețul unității + 35 × nivel | 16 |

- Mașinile de asediu sunt lente, dar au rază mare, trag întâi în clădiri și le fac daune de 5 ori mai mari.

**Conscription** nu te lasă să alegi: fiecare nivel cumpărat la o baracă aduce următoarea unitate din listă, la fiecare
val de pe culoarul ei. După fiecare bloc se blochează până duci baraca la tier-ul următor; atunci începe cu unitatea nou
deblocată. Prețul = prețul unității (pedestraș, arcaș sau preot 50, cavalerie 100, asediu 135) + 35 pentru fiecare nivel
deja cumpărat la aceeași baracă, deci unitățile grele costă mai mult, iar același tip de unitate se scumpește de la un nivel la
altul. Același nivel la toate trei barăcile costă cam cât costa înainte unul pentru toate culoarele.

| Nivel | Tier-ul barăcii | Unitatea adăugată pe culoar | Preț |
|---|---|---|---|
| 1–5 | Tier 1 | pedestraș, arcaș, preot, pedestraș, arcaș | 50, 85, 120, 155, 190 |
| 6–10 | Tier 2 | cavalerie, pedestraș, arcaș, preot, cavalerie | 275, 260, 295, 330, 415 |
| 11–16 | Tier 3 | asediu, pedestraș, arcaș, preot, cavalerie, asediu | 485, 435, 470, 505, 590, 660 |

„Cavalerie” e unitatea grea a civilizației (la vikingi, Huscarl-ul, care e infanterie grea). Ordinea și prețurile
sunt în `src/game/economy.ts` (`LEVY_BLOCKS`, `LEVY_UNIT_PRICE`, `LEVY_PRICE_STEP`).

### Abilitățile (gratuite)

Nu costă aur, doar se reîncarcă. Cifrele sunt în `src/game/config.ts` (`CASTLE_WRATH`, `REINFORCEMENTS`); cât ia
Castle Wrath unui erou e `MAX_UNIT_HP`, în `src/game/civs.ts`.

| Abilitate | Tasta | Ce face | Prima folosire | Reîncărcare |
|---|---|---|---|---|
| Castle Wrath | **F** | Ucide unitățile inamice din jurul cetății tale și de pe începutul culoarelor ei; eroii inamici pierd doar atâta viață cât are cea mai rezistentă unitate obișnuită (azi 520, Huscarl-ul vikingilor), deci scapă orice erou care are în acel moment mai multă viață (jurnalul spune care eroi au scăpat; după Castle Wrath-ul tău o spune și un anunț peste hartă) | la 1:00 | 120 s |
| Reinforcements | **R** | Un val în plus pe toate culoarele, trimis imediat, cu aceleași unități ca un val normal; unde baraca e distrusă, iese din castel | la 0:30 | 60 s |

### Eroii

- Fiecare imperiu are **doi eroi, de feluri diferite**, fiecare cumpărat cu **450 de aur** de la o baracă în picioare
  și trimis pe culoarul ei. Fiecare luptă singur, are o aură (ajută aliații din jur) și două abilități pe care le
  folosește singur:

  | Imperiu | Primul erou | Al doilea erou |
  |---|---|---|
  | Romans | Julius Caesar (cavalerie) | Vitruvius, inginerul lui Cezar (mașină de asediu: trage de la 280, lovește clădirile ×5 și le țintește întâi; *Field Repairs* repară castelul, turnurile și barăcile din jur cu 15% din viața lor) |
  | Dacians | Decebalus (infanterie) | Burebista, primul rege al dacilor uniți (cavalerie rapidă; *Thundering Charge*, *Call to Arms*) |
  | Egyptians | Ramesses II (car de luptă) | Imhotep, arhitect și vindecător (atacă de la 150 cu un fulger care sare la încă 2 inamici; vindecă aliații, foc pe un grup de inamici) |
  | Vikings | Ragnar Lothbrok (infanterie grea) | Ivar the Boneless, fiul lui Ragnar (aruncă sulițe de la 160; ploaie de sulițe, +30% daune pentru aliați) |

- **Amândoi pot fi pe hartă deodată, chiar pe același culoar**, iar aurele lor se adună pentru soldații din jurul
  amândurora. Fiecare are **nivelul, experiența și așteptarea lui**: moartea unuia nu-l privește pe celălalt.
- **Un erou e o singură dată pe hartă:** cât e în viață, nu-l poți cumpăra din nou. **Așteptarea pornește când moare:**
  45 s + 5 s × nivelul eroului.
- **Adus înapoi mai devreme, pe aur:** cât aștepți, îl poți cumpăra oricând, cu **10 aur în plus pentru fiecare
  secundă rămasă** (un erou de nivel 10 abia căzut: 95 s, deci 450 + 950 = 1.400 de aur; prețul scade apoi cu 10 pe
  secundă, până la 450). Plata încheie așteptarea, iar la următoarea moarte începe una nouă. E locul unde merge aurul
  când nu mai ai ce upgrade-uri cumpăra. Pe cardul eroului („Send Caesar”, „Send Vitruvius”), plata peste 450 cere a
  doua apăsare pe același card în 3 secunde, ca să nu plătești din greșeală.
- Lovește clădirile la fel de tare ca un cavalerist (×3); mașinile de asediu rămân mai bune (×5), la fel Vitruvius.
- **Nivele, fără limită:** eroul primește experiență când dă el lovitura de grație (atac sau abilitate), cât aurul
  pe care îl aduce victima: 5–15 pentru unități, 150 pentru un erou, 80 pentru un turn, 100 pentru o baracă, 250 pentru un castel.
  Nivelul 2 cere 30 de experiență, fiecare nivel următor cu 15 mai mult (45, 60, 75...).
- **Puțină experiență și de la restul armatei:** când altcineva de-ai tăi (soldați, celălalt erou, turnuri, castel sau Castle Wrath)
  ucide aproape de erou, el primește **10%** din experiența victimei (0,5–1,5 pentru o unitate, 15 pentru un erou,
  8 pentru un turn, 10 pentru o baracă, 25 pentru un castel). „Aproape” înseamnă că victima moare la cel mult 200 de unități de hartă
  (≈ 24 m) de erou, puțin peste cât bat arcașii și turnurile: se pune lupta din jurul lui, nu ce se întâmplă în restul
  hărții. Cât e mort sau necumpărat, nu primește nimic.
- Fiecare nivel: **+8% viață maximă și daune** și **+10% putere pentru abilități și aură** (daune, vindecare,
  bonusuri; reducerea daunelor primite merge până la cel mult -80%). La trecerea de nivel eroul primește și viața câștigată.
- **Nivelul rămâne și după moarte:** eroul cumpărat din nou vine cu nivelul la care ajunsese, deci un erou ținut
  în viață și trimis unde are ce ucide devine tot mai greu de oprit (dar se și așteaptă mai mult după el).
- În meciurile între calculatoare, eroii ajung de obicei la nivelul 4–8 până la final, iar cel mai bun la 7–11;
  câștigătorul are de regulă unul dintre cei doi eroi cu cel mai mare nivel.
- Pe hartă, deasupra eroilor tăi scrie numele și nivelul („Caesar Lv 7”, auriu); deasupra celor ai adversarilor, doar
  nivelul („Lv 7”, alb). Sus în panou, cardul eroilor are câte un rând pentru fiecare (pe telefon, câte o coloană):
  nivelul, viața sau cât mai e de așteptat și cât costă să-l aduci înapoi mai devreme. Cât e pe hartă, cardul lui de la
  barăci scrie „In battle” în loc de preț.
- Al doilea erou nu are model 3D propriu: e desenat cu modelul unei unități a imperiului lui (onagrul, călărețul dac,
  preotul lui Sekhmet, aruncătorul de sulițe), de 1,35 ori mai mare, cu inelul auriu și eticheta de erou.
- Constantele sunt în `src/game/heroes.ts` (`HERO`, cu `revivePerSecond` pentru aducerea mai devreme, și `HERO_LEVELS`);
  eroii fiecărui imperiu sunt în `HEROES` (primul în `FIRST`, al doilea în `SECOND`).

### Victory Monument (cel prea bun valorează mai mult)

Ca jocul să nu fie decis prea devreme, cine o ia mult înaintea celorlalți devine o țintă mai bănoasă:

- La fiecare 5 secunde (după primele 2 minute) se compară **tot aurul câștigat de la începutul meciului**
  (venit, recompense și pradă, fără War Chest) al fiecărui imperiu încă în joc. Cel de pe primul loc e „prea bun” dacă are cu cel puțin
  **800 de aur** mai mult decât al doilea și:

| Nivel | Aur câștigat față de al doilea | Unitățile lui (și eroul) valorează |
|---|---|---|
| 1 | de 1,3 ori | +50% aur |
| 2 | de 1,6 ori | +100% aur |
| 3 | de 2 ori | +150% aur |

- Atunci, **în spatele castelului lui, dincolo de zid, se ridică un monument** (un obelisc cu benzi aurii,
  câte una pe nivel, și eticheta „Bounty +X%”). Panoul jucătorilor, rândul de sub aur și jurnalul arată cine îl are.
- Recompensa mărită se aplică oricui îi ucide unitățile (atacuri, abilități de erou, Castle Wrath); eroii primesc
  și experiență pe măsură.
- Un nivel cade doar când avansul scade clar sub prag (cu 0,1 sub el), ca monumentul să nu apară și să dispară
  întruna; când ceilalți îl ajung, monumentul se scufundă. Un imperiu eliminat nu are monument.
- În meciurile între calculatoare, monumentul apare cam în două din trei, de cele mai multe ori la egipteni sau la cine joacă
  economic, fiindcă ei strâng cel mai mult aur; jumătate dintre cei care îl au pierd până la urmă meciul.
- Constantele sunt în `src/game/config.ts` (`MONUMENT`).

### Evenimentul „Battle Formations”

Fără formație, fiecare unitate merge cu viteza ei, iar grupul se întinde pe culoar. În 80% din meciuri apare,
o singură dată, evenimentul formațiilor: devreme (înaintea unuia din valurile 3–6) sau târziu (valurile 12–18).
Jocul se oprește și fiecare jucător alege, într-un pop-up, una din variantele de mai jos. Jocul rămâne oprit până aleg toți;
în multiplayer, după 30 de secunde alege calculatorul pentru cine n-a ales. Calculatoarele aleg pe loc, după personalitate:
agresivul Wedge, echilibratul Battle Line, defensivul Shield Wall, iar cel economic War Chest. La un eveniment târziu ia și
el Battle Line: aurul ar însemna atunci doar cât câștigă oricum într-un minut și ceva, iar în lupta finală i-ar lipsi
formația.

| Alegere | Stil | Ce face |
|---|---|---|
| Wedge | Agresivă | Formă de V, cu grele și pedestrași în vârf; pasul mediu al grupului; +20% daune timp de 8 secunde, de la capăt de fiecare dată când formația dă de un inamic nou (adică în cea mai mare parte a luptei); −1 armură |
| Battle Line | Balansată | Rânduri de câte 3, pedestrașii în față, arcașii și preoții în spate; pasul celui mai lent soldat; +5% daune, +1 armură |
| Shield Wall | Defensivă | Pedestrașii în formă de U (un rând în față, restul pe laturi), arcașii și preoții înăuntru, niciun pedestraș în spate; +3 armură; soldații nu urmăresc departe inamicii; merge cu 10% sub pasul celui mai lent, iar cât are mașini de asediu merge cu pasul lor (fără să le aștepte) |
| War Chest | Fără formație | Aur în loc de formație: 1100 + 110 × numărul valului (nu contează ca aur câștigat, deci nu ridică un Victory Monument) |

Când formația dă de inamici la care se poate ajunge pe jos, se sparge: toți soldații ei atacă inamicii cu care se luptă tovarășii lor.
Dacă lupta e după colț, cei care n-au drum drept până la ea (de exemplu arcașii din spate) merg acolo pe culoar, prin colț,
în loc să aștepte pe loc; dacă e pe alt culoar al cetății lor, cei care n-au ieșit încă din cetate trec prin ea până acolo.
Un inamic de peste câmp (de pe alt culoar) nu o oprește: arcașii trag în el din mers; nici un soldat
care a fugărit inamici pe alt culoar sau a rămas mult în urmă (peste 250 de unități) nu o ține pe loc și nu o întoarce din
drum: el se luptă cu ei până termină, apoi vine după ea. Doar dacă toți soldații ei sunt așa, îi așteaptă.

După luptă, **nimeni nu dă înapoi**: formația se reface în dreptul primilor soldați, acolo unde a ajuns lupta, chiar și după
colț. Ei stau pe loc (cel mult se mută în lateral, în dreptul rândului lor), iar ceilalți vin din urmă la locurile lor;
formația îi așteaptă cel mult 5 secunde, apoi pleacă mai departe. Dacă între timp apare un inamic, cei din față intră direct
în luptă. Mașinile de asediu nu mai fac parte din ea după prima luptă: merg de acum pe cont propriu.
Formațiile aliate trec una pe lângă alta. La cetatea inamică se desface și fiecare atacă pe cont propriu.
Fiecare soldat ține doar de formația cu care a ieșit din baracă: oricât s-ar îndepărta în luptă sau oricât s-ar amesteca
cu alte grupuri, își ia iar locul din ea. Cine a rămas în urmă vine prin colțul prin care a trecut formația, dacă drumul drept
trece peste iarbă.
Doar pe un culoar al cetății lui cu baraca distrusă rămâne și merge mai departe singur (vezi „Cetatea ta”).
Dacă nu are drum până la ea (nici până la acel colț) sau stă blocat câteva secunde departe de locul lui, iese din formație și
merge mai departe singur, pe culoare, pe drumul formației. Cifrele formațiilor sunt provizorii (fără balansare); doar aurul din
War Chest și durata șarjei de la Wedge sunt alese din meciuri între calculatoare.

### Calculatorul

Calculatorul nu trișează: are același aur, aceleași prețuri și aceleași unități ca tine. Fiecare imperiu
controlat de el are o personalitate (agresiv, defensiv, economic sau echilibrat), adică un **plan de joc**. O primește la
întâmplare la fiecare meci, oricare i-ar fi imperiul, deci nu mereu pe cea la care acela e cel mai bun (vezi „Specialitățile”),
ca meciurile să nu semene între ele:

- **Deschiderea:** o ordine fixă a cumpărăturilor la începutul meciului, cu mici variații de la un meci la altul.
  De exemplu, cel economic începe cu Trade Routes, cel agresiv cu Forged Weapons și tier-ul barăcilor, cel defensiv cu
  Fortify Castle, iar cel echilibrat ia pe rând câte un nivel din fiecare upgrade de la castel.
- **Jocul târziu:** după deschidere, cumpără pe rând dintr-o listă, la nesfârșit, iar când a terminat-o, și upgrade-urile
  de la castel care nu erau în ea. Eroul din listă e oricare dintre cei doi care nu e pe hartă (întâi cel gata, cu prețul
  obișnuit), deci îi cumpără pe amândoi. Când toate upgrade-urile ajung la maxim, îi rămân de cumpărat doar eroii: pe unul
  mort plătește ca să-l aducă înapoi mai devreme.
- **Apărare:** când baza e atacată (cel puțin 8 inamici lângă castel sau cetatea, adică castelul plus turnurile și barăcile,
  pierde peste 5% din viață în 10 secunde), cumpără întâi Fortify Castle sau Tempered Armor. La un atac mare (12+ inamici), trimite un val
  în plus, care se adună lângă castel, și scoate un erou care nu e deja pe hartă (cel mai ieftin): dacă amândoi sunt
  morți și are aurul, plătește ca să-l aducă înapoi mai devreme. După o cumpărătură pentru apărare, revine la plan cel puțin 15 secunde.
- **Barăcile:** un pas din plan cu tier-ul sau cu Conscription înseamnă câte un nivel la fiecare baracă în picioare, pe
  rând: întâi la cea rămasă în urmă, iar la egalitate pe culoarul de unde e atacat sau, dacă nu e, pe cel spre inamicul cu
  cetatea cea mai slăbită. O baracă distrusă o reclădește înaintea planului, dar cât e atacat se apără întâi.
- **Conscription:** urmează aceeași ordine fixă ca jucătorul; cât e blocat (așteaptă tier-ul), trece la următorul pas din plan.

### Modul spectator

Butonul **Watch AI battle** din meniu pornește un meci între patru calculatoare. În panoul lateral vezi, pentru
fiecare, personalitatea, aurul, ce vrea să cumpere (și la ce baracă) sau dacă se apără. E util ca să verifici cum joacă.

### Statistici

La finalul meciului (și când ești eliminat) apare ecranul de statistici, pentru toți cei patru jucători. Îl poți
deschide oricând în timpul meciului cu butonul **Statistics** sau tasta **T**; cât e deschis, jocul stă pe pauză (în multiplayer, nu).

- **Summary:** un tabel cu locul și cât a rezistat fiecare; armata (unități trimise, pierdute, ucideri, raportul
  ucideri / pierderi, cea mai mare armată); lupta (daune făcute unităților și clădirilor, viață refăcută de preoți și de
  abilitățile eroului, turnuri, barăci și castele distruse); economia (aur câștigat, cheltuit pe upgrade-uri și pe eroi,
  aur rămas, upgrade-uri). Cel mai
  bun la fiecare rând e marcat cu ★. Ținând mouse-ul pe „Units trained” vezi câte unități de fiecare tip.
- **Over time:** grafic cu evoluția în timp (o „fotografie” la fiecare 5 secunde): mărimea armatei, ucideri,
  aur câștigat și cât a mai rămas din castel, turnuri și barăci. Cu mouse-ul pe grafic vezi valorile exacte.

### Sunet

Muzica de fundal e o melodie medievală originală (lăută, flaut, bâzâit de cimpoi; în meci intră și tobele), iar
evenimentele importante au efecte: cornul de la fiecare val, turn, baracă și castel prăbușit, Castle Wrath, eroul
trimis, căzut sau trecut de nivel, aurul cheltuit, monumentul, formațiile, victoria și înfrângerea. Evenimentele care te
privesc se aud tare, cele dintre ceilalți mai încet. Totul e sintetizat în browser (Web Audio), deci nu se descarcă
niciun fișier de sunet. Butonul 🔊 de lângă titlul panoului (sau tasta **M**) oprește / pornește tot sunetul; volumele se
reglează din **Settings** (în meniu și ⚙ în panoul meciului). În singleplayer, jocul stă pe pauză cât e deschisă
fereastra Settings. Setările rămân salvate în browser.

### Efecte vizuale

Focul din Castle Wrath, abilitățile eroilor și fulgerul preoților romani strălucesc (bloom), culorile sunt puțin mai
vii, colțurile ecranului puțin mai întunecate, iar camera se cutremură când cade un castel sau când îți folosești
Castle Wrath. Se pot opri din **Settings → Visual effects**, dacă jocul merge greu pe un telefon slab.

### Modelele 3D

Soldații, eroii, mașinile de asediu, cetățile, copacii și terenul sunt modele 3D făcute după epoca fiecărui imperiu:
legionari din vremea lui Cezar, daci de pe Columna lui Traian, egipteni din Regatul Nou, vikingi ai lui Ragnar. Cele mai
multe vin din jocul liber [0 A.D.](https://play0ad.com/) și din două moduri ale lui; autorii și licența
(CC BY-SA 3.0) sunt în `art/LICENSE.md` și în joc, la **Credits**, în josul meniului.

Din **Settings → Graphics** alegi între **Realistic** (modelele astea) și **Classic** (forme simple, desenate din cod, mai
ușoare pentru un telefon slab), oricând, și în timpul meciului. Modelele au 3 MB în total și se descarcă o singură dată, din
meniu; după aceea merg și offline. Până sosesc, sau dacă nu se pot descărca, jocul arată formele simple, iar în Settings
scrie de ce; apăsat din nou, **Realistic** mai încearcă o dată.

Clădirile și soldații au culorile lor istorice, iar cea a jucătorului se vede pe steaguri, scuturi și haine. Cu cât camera
e mai sus, cu atât prind mai mult din ea și acoperișurile. Soldații se colorează cu totul doar aproape de zoom out maxim, ca
să știi dintr-o privire ale cui sunt; puțin mai jos își arată din nou echipamentul.

În simulare unitățile stau foarte aproape una de alta. Pe ecran, cele care s-ar acoperi se depărtează cu câteva
unități, fără ca lupta să se schimbe. Mersul ține pasul cu drumul făcut, iar lovitura cade când scade viața adversarului.

### Offline și aplicație pe telefon

După prima vizită, jocul e păstrat în browser (service worker): singleplayer-ul pornește și fără internet, iar
vizitele următoare nu mai descarcă jocul de pe server. Pe telefon, din meniul browserului alegi „Add to Home screen” /
„Install app” (pe Android apare și butonul **Install app** în Settings) și jocul se deschide ca o aplicație, pe tot
ecranul. Multiplayer-ul are nevoie de internet (fără conexiune, ecranul lui spune asta și butoanele sunt oprite).
Când apare o versiune nouă, se încarcă singură la întoarcerea în meniu, nu în mijlocul meciului sau în lobby.

### Panoul de debug și test

Cu `?debug` în adresă (de exemplu `https://…/empires-chaos/?debug`) apare panoul de debug (în `npm run dev` se
deschide și din Settings → Debug panel). Se descarcă separat, doar atunci.

- **Performance:** cadre pe secundă, timpul pe procesor și pe placa video, câte desene face placa video pe cadru;
  rezoluția și umbrele, ca să vezi ce costă.
- **Match** (doar singleplayer): +1000 aur, valul următor acum, viteză până la 32x, abilitățile și eroii gata,
  primul sau al doilea erou +1 nivel, Battle Formations acum, dărâmă un turn, o baracă sau castelul unui adversar, dărâmă o baracă de-a ta
  (ca să încerci reclădirea), câștigă / pierde pe loc.
- **Visual effects:** strălucirea, vigneta, saturația și contrastul, reglate pe loc; cutremurul camerei.
- **Sound:** fiecare efect sonor, ca să-l auzi fără să aștepți evenimentul.

## Scara hărții

Harta, unitățile și clădirile au proporții apropiate de realitate: un om are cam 15 unități înălțime (≈ 1,8 m),
deci o unitate ≈ 12 cm.

| Ce | Mărime în joc | ≈ în realitate |
|---|---|---|
| Pedestraș | 15 înălțime | 1,8 m |
| Culoar | 80 lățime | 10 m |
| Copac | 50–80 înălțime | 6–10 m |
| Zidul din spatele castelului | cam 34 înălțime, la 155 de castel | 4 m înălțime, la 19 m de castel |
| Turn de apărare | 75–80 înălțime, cu acoperiș | 9 m |
| Baraca | 28–40 înălțime, 50 lățime | 3–5 m înălțime, 6 m lățime |
| Castelul | 90–120 înălțime, fără steaguri | 11–14 m |
| Harta | 1800 × 1800 | 215 m × 215 m |

## Controale

| Ce | Cum |
|---|---|
| Mutarea camerei | Tragi cu mouse-ul (click stânga) sau cu un deget, **WASD** / săgeți |
| Zoom | Rotița mouse-ului (pe telefon: ciupit cu două degete) |
| Rotirea camerei | **Q / E** sau tragi cu click dreapta; pe telefon rotești două degete |
| Înapoi la castelul tău | **H**; pe telefon și tabletă, butonul cu un castel din stânga jos a hărții |
| Pauză / viteză | **Space** = pauză, **1 / 2 / 3** = viteză 1x / 2x / 4x |
| Clădirile tale | Le apeși pe hartă sau în panou; **X** = castelul, **C / V / B** = baraca din stânga, din mijloc, din dreapta |
| Abilități | **F** = Castle Wrath, **R** = Reinforcements |
| Statistici | **T** sau butonul **Statistics** (T / Escape le închid) |
| Sunet pornit / oprit | **M** sau butonul 🔊 (volumele, din **Settings**) |

Pe ecranele tactile (telefon, tabletă), explicațiile „i” arată doar gesturile, fără taste, iar butoanele celor două
abilități sunt mai înalte; pe telefonul ținut vertical stau una lângă alta, în panoul de sub hartă. Tot acolo, întâi vin
abilitățile, aurul, eroii și cetatea ta, iar titlul, timpul și valul coboară sub ele, ca să vezi ce vinde clădirea pe care
o atingi. Pe telefonul ținut pe lat, panoul stă în dreapta hărții, ca pe calculator.

### Camera

La începutul meciului, camera arată o clipă toată harta, cu castelul tău jos, ca să vezi unde sunt ceilalți (pe o
tabletă ținută în picioare încap doar castelul tău și cel din față), apoi coboară singură, în puțin peste o secundă, la
cetatea ta: cât mai aproape, ca să se vadă detaliile, dar cu toate barăcile, turnurile și zidul pe ecran. Dacă miști camera
în timpul coborârii, sare direct la castel și te ascultă pe tine. Pornește direct pe castel cine reintră într-un meci
început, are jocul în alt tab când pornește meciul sau și-a setat sistemul pe mișcare redusă. Cine doar privește un meci
între calculatoare pornește de sus, deasupra pieței din mijloc.

Restul hărții se vede cu zoom out și mutând camera. Zoom out se oprește la un nivel de unde încap o cetate întreagă și
începutul culoarelor ei, cam același pe orice ecran, iar camera nu iese de pe hartă: în jurul ei pădurea continuă, în cerc,
și se pierde treptat într-un verde închis.

Când te apropii, barele clădirilor și inelele de pe sol rămân la fel de mari pe ecran, ca să nu acopere clădirile și eroii.
Numele castelelor se văd doar de sus, unde se citesc și pe telefon: pe măsură ce te apropii devin transparente, iar la
vederea de început a meciului au dispărut de tot, ca să se vadă ce se întâmplă în cetate. Barăcile nu au nume pe hartă; îl au
pe filele din panou (Left / Middle / Right).

## Civilizații

| Civilizație | Melee (infantry) | Ranged (archer) | Priest | Tier 2 | Tier 3 (siege) | Specific |
|---|---|---|---|---|---|---|
| Romans | Legionary | Sagittarius | Haruspex | Equites (cavalry) | Onager | Armură foarte mare |
| Dacians | Falx Warrior | Dacian Archer | Priest of Zalmoxis | Dacian Rider (cavalry) | Wolf Catapult | Daune mari corp la corp |
| Egyptians | Khopesh Warrior | Egyptian Archer | Priest of Sekhmet | War Chariot (cavalry) | Sun Catapult | Arcași care trag mai departe decât ceilalți |
| Vikings | Berserker | Spear Thrower | Gothi | Huscarl (infantry) | Stone Thrower | Viață mare, atac rapid |
| Atlanteans *(TEST)* | Titan Guard | Storm Caller | Oracle of Poseidon | Leviathan Knight (cavalry) | Tide Engine | Mult prea puternică, doar pentru testare |

### Specialitățile

Fiecare imperiu primește ceva în plus, doar el, de la upgrade-urile de la castel, așa că fiecare e cel mai bun la alt fel de
a juca. În meniu nu scrie explicit la ce e bun fiecare: se înțelege din descrierea specialității. Nu obligă pe nimeni: orice imperiu se poate juca oricum.

| Imperiu | Se descurcă cel mai bine la | Specialitatea | Ce face | De unde vine |
|---|---|---|---|---|
| Romans | apărare | Great Shields | Fiecare nivel de Fortify Castle micșorează cu 12% daunele pe care săgețile (ale arcașilor și ale turnurilor) le fac armatei | [Scutumul](https://en.wikipedia.org/wiki/Scutum), scutul mare al legionarilor, și *testudo*, formația în care îl lipeau de ale vecinilor |
| Dacians | echilibru | United Tribes | Toată armata face cu 10% mai multe daune pentru fiecare nivel la care au ajuns toate cele patru upgrade-uri de la castel (contează cel mai mic dintre ele) | [Burebista](https://en.wikipedia.org/wiki/Burebista), primul rege care a unit triburile geto-dace |
| Egyptians | economie | Gold of Valor | Fiecare nivel de Trade Routes aduce cu 20% mai mult aur pentru fiecare unitate inamică ucisă | „Aurul vitejiei”, cu care faraonul își răsplătea ostașii pentru dușmanii uciși; l-a primit și [Ahmose, fiul lui Ebana](https://en.wikipedia.org/wiki/Ahmose,_son_of_Ebana) |
| Vikings | atac | Plunder | Loviturile în clădirile inamice aduc aur: 20 la fiecare 1.000 de daune pentru fiecare nivel de Forged Weapons de peste Trade Routes (ori pradă, ori comerț) | Raidurile după pradă: în 845, la Paris, regele francilor a scăpat de ei cu [7.000 de livre](https://www.fordham.edu/halsall/source/843bertin.asp) |

La castel, un rând în plus arată cât primești acum și cât vei primi după nivelul următor, iar la „i” e regula întreagă.
Cifrele sunt la fiecare imperiu, în `src/game/civs.ts` (`specialty`), iar regulile în `src/game/specialties.ts`.

**Viteze:** depind de cât de grea e echiparea, cât mai aproape de realitate.

| Tip | Viteză | Unități |
|---|---|---|
| Asediu greu / asediu | 28 / 30 | Onager / celelalte catapulte |
| Pedestraș cu armură grea | 48 | Legionary, Huscarl |
| Pedestraș | 54 | Khopesh Warrior |
| Arcaș | 58 | toți arcașii |
| Pedestraș fără armură, aruncător de sulițe | 60 | Falx Warrior, Berserker, Spear Thrower |
| Cavalerie / car de luptă / cavalerie ușoară | 85 / 90 / 95 | Equites / War Chariot / Dacian Rider |

Preoții merg cu viteza pedestrașilor din imperiul lor. Unitățile merg fiecare cu viteza ei (în afară de cele aflate
într-o formație, vezi „Battle Formations”).

**Clădirile** fiecărui imperiu sunt desenate după cele adevărate ale vremii (`src/render3d/architecture.ts`); acoperișurile
și steagurile au culoarea jucătorului.

| Civilizație | Castelul | Baraca | Turnurile și zidul |
|---|---|---|---|
| Romans | Principia (sediul din mijlocul unui castru): portic cu fronton, bazilică, turn cu acvilă | Joasă, văruită, cu soclu roșu, portic și acoperiș de țiglă | Turnuri de pază ca pe limes, văruite, cu galerie de lemn; zid de piatră cu brâie de cărămidă |
| Dacians | Terasă cu „Soarele de andezit” de la Sarmizegetusa Regia și turn-locuință ca la Costești-Cetățuie: calcar, cărămidă, etaj de lemn | Din lemn și lut pe temelie de calcar, acoperiș înalt, stindardul *draco* | *Murus dacicus* din blocuri mari de calcar, cu parapet de lemn |
| Egyptians | Templu fortificat din Regatul Nou (ca Medinet Habu): piloni cu catarge, obeliscuri, sală hipostilă | Joasă, cu acoperiș-terasă, umbrar de pânză și intrare între doi piloni mici | Ziduri înclinate de cărămidă nearsă tencuită, creneluri rotunjite |
| Vikings | Sala mare a unui rege (ca la Lejre), pe o movilă cu palisadă | Casa lungă de la Trelleborg: pereți arcuiți ca o corabie, proptele înclinate, dragoni la frontoane | Val de pământ rotund cu fața din stejar și palisadă; turnuri de lemn cu scuturi |

**Atlanteans** e o civilizație de test: câștigă singură un meci în vreo două minute și jumătate de joc (cam un minut
adevărat la viteza 4x), ca să poți verifica rapid finalul meciului. Nu apare în meniu: se vede doar dacă adaugi `?test` la adresa jocului
(de ex. `http://localhost:5173/?test`). O poți alege doar tu; calculatorul nu o primește niciodată. Clădirile și le
împrumută de la romani.

## Structura codului

```
src/
  game/        logica jocului, fără grafică (se poate testa și rula mai repede decât timpul real)
    config.ts  constante: dimensiunea hărții, valuri, castel, cetate, turnuri și barăci
    civs.ts    civilizațiile, statisticile unităților și vrăjile preoților
    economy.ts aurul și upgrade-urile de la castel și de la barăci (costuri, efecte, texte din magazin)
    specialties.ts specialitatea fiecărui imperiu: ce primește în plus de la upgrade-urile de la castel, cu textele ei
    heroes.ts  eroii: statistici, aure, abilități, nivele
    formations.ts evenimentul „Battle Formations”: formele și bonusurile lor
    counters.ts clasele unităților și tabelul de counter-e
    ai.ts      calculatorul: planul de joc al fiecărei personalități, apărarea, alegerea după counter-e
    map.ts     pozițiile castelelor, turnurilor și barăcilor, graful de culoare, zidul din spate și unde se poate merge
    spatial.ts grila care găsește rapid unitățile din apropiere
    steering.ts cum ocolește o unitate pe cine stă pe loc
    rng.ts     numere aleatoare cu seed, ca meciurile să se poată repeta în teste
    sim.ts     simularea: valuri, alegerea țintei și a culoarului, ordinea în care cad clădirile, luptă, aur, upgrade-uri,
               eliminare, statisticile meciului
  render3d/    desenarea 3D cu Three.js (nu conține logică de joc)
    Renderer3D.ts  scena, luminile, umbrele și bucla de desenare
    effects.ts     efectele de după randare: strălucire (bloom), culori, vignetă
    camera.ts      camera de tip RTS (mutare, zoom, rotire, cutremur), începutul meciului, limitele ei și butonul cu castelul
    terrain.ts     terenul, dealurile, culoarele, terenul cetăților, copacii și pietrele
    castles.ts     cetățile: castelul, turnurile și barăcile (cu ruine când cad și schele cât se reclădesc), zidul din
                   spate, barele de viață și numele
    architecture.ts clădirile fiecărui imperiu în forma simplă: castel, turn, baracă, zid
    buildingPicker.ts alegerea clădirilor tale de pe hartă (click, atingere) și inelul din jurul celei alese
    units.ts       unitățile: unde se desenează, formele simple, barele de viață și proiectilele
    glide.ts       momentul dintre doi pași ai simulării, ca mișcarea să fie lină și la 120 de cadre pe secundă
    spacing.ts     depărtează pe ecran unitățile care s-ar acoperi și le ține în afara clădirilor
    models/        modelele 3D din art/
      library.ts   descarcă pachetele o singură dată și le ține în browser
      pack.ts      citește un pachet: forme, oase, mișcări, texturi
      soldiers.ts  desenează sute de unități animate dintr-un singur apel, cu culoarea fiecărui jucător
      army.ts      ce mișcare face fiecare unitate: mers, trap, atac, cădere
      buildings.ts clădirile; nature.ts copacii și terenul; eye.ts cât de departe e camera (detalii mai puține de departe)
    heroFx.ts      efectele abilităților eroilor
    spellFx.ts     vrăjile preoților: fulgerul, grindina și vindecarea
    wrath.ts       efectul pentru Castle Wrath
    monument.ts    monumentul din spatele castelului (Victory Monument)
    prank.ts       textul de pe iarbă (oprit)
    materials.ts   ajutoare pentru geometrii și culori
    coords.ts      trecerea de la coordonatele simulării la cele 3D
  audio/       sunetul, sintetizat cu Web Audio (fără fișiere de sunet)
    audio.ts       motorul: volume, pornirea la primul gest, ce sunet la ce eveniment
    music.ts       muzica de fundal: cântă partitura în buclă
    score.ts       partitura (notele melodiei și acordurile), fără sunet, ca s-o poată verifica testele
    sfx.ts         efectele sonore și ce eveniment din meci pornește fiecare
    synth.ts       instrumentele: lăută, flaut, bâzâit, tobe, corn, clopote, prăbușiri, foc
  debug/
    debugPanel.ts  panoul de debug și test (`?debug`), încărcat doar la cerere
  net/         multiplayer, partea din browser
    protocol.ts    mesajele dintre browser și server și starea meciului trimisă de server (folosit de amândouă)
    client.ts      conexiunea WebSocket și adresa serverului
    netMatch.ts    meciul de multiplayer văzut din browser: copia simulării și interpolarea mișcării
  match.ts     pauză, viteză și pașii ficși ai simulării (și ce au în comun meciul local și cel de multiplayer)
  main.ts      meniul, panoul lateral, abilitățile, jurnalul și tastele (HTML)
  fortress.ts  „Your fortress” din panou: castelul și barăcile, cu magazinul fiecăreia
  dom.ts       ajutoare pentru HTML-ul panoului
  stats.ts     ecranul de statistici: tabelul și graficul în timp (SVG)
  infoTip.ts   iconițele „i” cu explicații
  settings.ts  fereastra Settings: volume, grafica (Classic / Realistic), efecte vizuale, offline / instalare
  pwa.ts       jocul offline și instalabil (service worker-ul e generat de vite-plugin-pwa în vite.config.ts)
  style.css    stilurile paginii
  assets/menu-bg.webp  imaginea de fundal a meniului și a lobby-ului (cele patru imperii)
public/icons/  iconițele aplicației (icon.svg e sursa; PNG-urile sunt pentru telefon)
art/           modelele 3D (.pack), cu autorii și licența lor: README.md, LICENSE.md
server/        serverul de multiplayer (Node.js)
  rooms.ts     camerele: creare cu UUID, intrare, alegerea civilizației, rularea meciului, AI în locul celor plecați,
               plus limitele și verificarea site-ului de pe care vine conexiunea
  app.ts       serverul HTTP: jocul din dist/ (pe Render, drumul spre GitHub Pages), /health, antetele de securitate
  compress.ts  fișierele jocului comprimate (brotli, gzip): pregătite la build, doar citite de server
  load.ts      cât poate duce serverul: câte meciuri încap pe procesor și cât de încărcat e acum
  index.ts     serverul de producție (`npm start`, și pe Render): pornește app.ts pe portul PORT
scripts/
  compress-dist.ts  comprimă dist/ la finalul build-ului
tests/
  sim.test.ts          simularea: luptă, economie, eroi, formații, AI
  steering.test.ts     lupta corp la corp: unu la unu, înconjurare, așteptarea la rând, nimeni nu împinge
  priests.test.ts      preoții: valuri, vindecare, fulger, grindină, vrăjile trimise în multiplayer
  specialties.test.ts  specialitățile imperiilor: scuturi, aur pentru ucideri, pradă, unire, textele lor
  match.test.ts        ritmul meciului față de ceas, la 1x și 2x
  camera.test.ts       camera la începutul meciului, pentru fiecare poziție de pe hartă, cât de sus și până unde se duce,
                       butonul cu castelul și clădirile tale apăsate pe hartă
  multiplayer.test.ts  camerele, cu clienți WebSocket adevărați
  security.test.ts     mesaje falsificate, limite, antete
  audio.test.ts        partitura, ce sunet pornește fiecare eveniment, comenzile panoului de debug
  models.test.ts       modelele 3D: fiecare unitate și clădire are unul, pachetele rămân mici și se descarcă o dată,
                       mișcarea e lină, unitățile nu se acoperă
  ui.test.ts           interfața: meniul, panoul, tastele, ferestrele, statisticile, camera de multiplayer
  balance.ts           scriptul de echilibrare (nu rulează la npm test)
.github/
  workflows/deploy.yml publică jocul pe GitHub Pages la fiecare push pe main
  workflows/ci.yml     verificările de pe PR: teste, typecheck, build
  dependabot.yml       PR-uri automate pentru versiuni noi ale pachetelor
.node-version      versiunea de Node, pentru Render și pentru GitHub Actions
.claude/agents/        agenții pentru Claude Code (vezi CLAUDE.md)
  explorer.md          răspunde la întrebări despre cod (Haiku, doar citește)
  reviewer.md          review înainte de PR, după regulile proiectului (Opus, citește diff-ul și raportează)
  balance.md           echilibrul civilizațiilor: main față de branch, cu meciuri între calculatoare (Sonnet)
  ux.md                interfața: propuneri pentru funcții noi și review cu jocul pornit (Opus)
.claude/           agenții și skill-urile Claude Code: ai noștri + Claude Code Game Studios (MIT)
project.yaml       setările studioului; ghidul lui: docs/WORKFLOW-GUIDE.md
design/game-brief.md                 jocul pe o pagină, pentru skill-urile studioului
production/project-stage-report.md   în ce etapă e proiectul și ce mai lipsește
```

## Plan

1. **Nucleul jocului:** hartă, culoare, valuri automate, luptă, eliminare *(gata)*
   - **3D:** grafică 3D cu Three.js și cameră tip RTS *(gata)*
   - **Modele 3D** istorice pentru unități, cetăți și hartă *(gata)*
2. **Economia:** aur, magazin, tier-uri de unități, upgrade-uri de atac și armură *(gata)*
3. **AI mai deștept:** cum aleg unitățile ținta și culoarul, counter-e de bază, calculator cu plan de joc, modul spectator *(gata)*
   - mai târziu: formații și marș în grup (ca upgrade), tactici de luptă, tipuri de armură (light / heavy),
     sulițași / spadasini, cumpărarea de unități (ca upgrade)
4. **Eroii și turnurile**
   - **Cetăți:** câte 2 turnuri de apărare și o baracă pe culoar, care cad pe rând înaintea castelului; clădiri care se apasă, diferite la fiecare imperiu *(gata)*
   - **Eroii:** doi eroi pe imperiu, de feluri diferite, fiecare cu aură, două abilități și nivele fără limită *(gata)*
5. **Multiplayer:** camere cu cod UUID, 4 jucători, AI pe locurile goale și în locul celor deconectați, revanșă în aceeași cameră *(gata)*
6. **Finisare:** grafică, sunete, echilibrare

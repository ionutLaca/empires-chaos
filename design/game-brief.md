# Game Brief: Empires Chaos

> **Reverse-documented from implementation**: scris din `README.md`, `CLAUDE.md` și `src/`, pe 2027-01-02, la commitul
> `ee3cb13`. Spune ce face jocul acum. Unde nu se potrivește cu codul sau cu `README.md`, brief-ul e cel de corectat.
> Ce e marcat *(inferred (strong))* e dedus din joc, nu spus de autor. Cifrele stau doar în `README.md` și în `src/game/`.

## In your words

*(gol: brief-ul e scris din jocul deja făcut, nu dintr-o descriere a autorului)*

**Pitch:** Patru imperii istorice își trimit singure armatele pe trei culoare fiecare, iar tu hotărăști ce cumperi, unde și când, până rămâne un singur castel.

**Genre:** strategie pe culoare, cu valuri automate, după harta *Survival Chaos* din Warcraft 3

**Controls:** mouse, atingere sau taste: apeși castelul ori o baracă (X, C, V, B) și cumperi; F = Castle Wrath, R = Reinforcements; camera se trage, se apropie și se rotește. Lista întreagă: „Controale” din `README.md`.

**Hooks:** nu comanzi soldații, ci investești: la castel pentru toată armata, la o baracă doar pentru culoarul ei. Fiecare imperiu e cel mai bun la alt stil (atac, apărare, economie, echilibru).

**Intent:** merge și singur, contra calculatorului, și cu prietenii, în camere de 4

## Look and references
- Look: soldați, cetăți și copaci după surse istorice, pe o hartă în cruce, cu iarbă între culoare; culoarea jucătorului pe steaguri, scuturi și haine, iar de departe și pe acoperișuri. Grafica „Classic”, din forme simple, e pentru telefoanele slabe.
- References: *Survival Chaos* din Warcraft 3 (valurile automate, patru baze, ultimul castel).
- View: 3D · Camera: de sus, înclinată; pornește aproape de castelul tău; la zoom out încap o cetate și începutul culoarelor ei.

## First minute
Alegi un imperiu și apeși „Start game”. Camera arată toată harta, apoi coboară la castelul tău. Un text de pe hartă îți spune să apeși castelul sau o baracă; cumperi primul upgrade din aurul de început. Primul val iese din barăci, iar dacă te depărtezi vezi prima ciocnire de pe culoare. *(inferred (strong))*

## Challenge
Trei adversari cu aceleași prețuri și aceleași reguli ca tine, fiecare cu stilul lui; calculatorul nu trișează. Un culoar pierdut se plătește: fără baracă, acolo pleacă mai puține valuri, eroii nu mai pot fi trimiși, iar castelul rămâne descoperit până o reclădești, scump și în timp. Cine fuge prea departe cu aurul primește un Victory Monument, care îi face unitățile mai valoroase pentru ceilalți.

## Core loop
- Aurul vine în timp și din fiecare inamic ucis.
- Îl cheltui pe toată armata, pe un singur culoar, pe eroi sau pe economie.
- Valul următor arată dacă ai ales bine, iar counter-ele (infanterie, arcași, cavalerie, asediu) îți spun ce lipsește.
- Abilitățile gratuite, folosite la momentul potrivit, întorc o luptă pierdută.

## Goal & fail state
- Câștigi dacă rămâi cu ultimul castel în picioare. O cetate cade pe rând, pe oricare culoar: ambele turnuri, baraca dintre ele, apoi castelul.
- Pierzi când îți cade castelul; poți privi meciul mai departe.

## Features
- [x] Valuri automate pe trei culoare, cu lupte în care nimeni nu împinge pe nimeni
- [x] Economia și upgrade-urile, la castel și la fiecare baracă
- [x] Patru imperii cu unități, preot, doi eroi și specialitate proprii
- [x] Castle Wrath, Reinforcements și evenimentul Battle Formations
- [x] Calculatorul cu patru stiluri de joc și modul spectator
- [x] Multiplayer de 4, cu serverul care rulează meciul
- [x] Telefon, joc offline, sunet și statistici

## Avoid
- bonusuri ascunse pentru calculator
- derularea camerei de la marginea ecranului (scoasă la cererea autorului)
- explicații lungi direct în panou: stau la iconițele „i”
- orice mărește traficul sau costul pe Render (planul gratuit are 5 GB pe lună)

## Out of scope
- comandarea directă a soldaților *(inferred (strong))*
- clasament și conturi *(inferred (strong))*
- un al doilea nivel de dificultate *(inferred (strong))*
- imperiul de test Atlanteans în meniu

## Build order
1. Nucleul: hartă, culoare, valuri, luptă, eliminare, 3D *(gata)*
2. Economia: aur, magazin, upgrade-uri *(gata)*
3. Calculatorul: ținte, counter-e, plan de joc, modul spectator *(gata; tipurile de armură și sulițașii au rămas pentru mai târziu)*
4. Eroii, turnurile și cetățile *(gata)*
5. Multiplayer *(gata)*
6. Finisarea: grafică, sunete, echilibrare *(în lucru)*

---
**Who it's for / what they feel:** cine a jucat hărți custom de Warcraft 3 și vrea un meci scurt, în browser sau pe telefon, singur ori cu prietenii *(inferred (strong))*

**Games you love / don't:** *Survival Chaos* din Warcraft 3

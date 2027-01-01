# Modelele 3D

*The 3D models of the game, free to use under CC BY-SA 3.0: see [LICENSE.md](LICENSE.md) for the authors.*

Fiecare fișier `.pack` are tot ce ține de un imperiu (6 unități cu mișcările lor, castelul, turnul, baraca și zidul);
`harta.pack` are copacii și terenul. Împreună au 3 MB.

| Fișier | Unitățile (melee, ranged, heavy, siege, priest, hero) |
|---|---|
| `romani.pack` | legionar din vremea lui Cezar (cămașă de zale, scut oval), arcaș, călăreț, onagru, haruspex, Iulius Cezar călare |
| `daci.pack` | luptător cu falx, arcaș cu căciulă de pâslă, călăreț, balistă, preot al lui Zalmoxis, Decebal |
| `egipteni.pack` | luptător cu khopesh, arcaș, car de luptă, aruncător de pietre, preot al zeiței Sekhmet, Ramses al II-lea în car |
| `vikingi.pack` | berserker, aruncător de suliță, huscarl, trebuchet tras cu frânghii, gothi, Ragnar cu blană și topor |

## De unde vin

Modelele sunt din jocul liber 0 A.D. și din două moduri ale lui. Le-am potrivit la mărimea și viteza jocului nostru și am
făcut ce lipsea: cetatea dacică (după zidurile din Munții Orăștiei), falxul, scutul oval și steagul-balaur (după Columna
lui Traian), coroana albastră a lui Ramses, hainele preoților. Autorii și licența sunt și în joc, la **Credits**.

## Cum le citește jocul

`src/render3d/models/pack.ts` desface un pachet: e un fișier gzip cu `[lungimea antetului, u32][antet JSON][octeți]`.
Antetul are pentru fiecare unitate:

| Câmp | Ce înseamnă |
|---|---|
| `clips` | mișcările: `idle`, `walk`, `trot` (doar călăreții), `attack`, `death`, cu durata lor |
| `stride`, `trot` | cât drum face la un ciclu al mersului: dacă se schimbă mărimea, se schimbă și ele, altfel alunecă picioarele |
| `hit` | în ce moment al mișcării cade lovitura sau pleacă săgeata (0 = la început, 1 = la sfârșit) |
| `top` | la ce înălțime e creștetul (aici stă bara de viață) |
| `foot` | cât loc ocupă pe sol, ca unitățile înghesuite să se depărteze pe ecran (`src/render3d/spacing.ts`) |

`tests/models.test.ts` verifică dacă fiecare unitate și clădire are model și dacă pachetele rămân mici.

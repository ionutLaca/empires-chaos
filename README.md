# Empires Chaos

Joc de strategie 3D în browser, inspirat de harta custom *Survival Chaos* din Warcraft 3.
Patru imperii istorice, așezate în cruce (câte unul la mijlocul fiecărei laturi a hărții), își trimit automat armatele pe culoare.
Jocul este în limba engleză.
Ultimul castel rămas în picioare câștigă.

## Cum rulezi jocul

Ai nevoie de [Node.js](https://nodejs.org/) 20 sau mai nou.

```bash
npm install
npm run dev
```

Apoi deschide adresa afișată în terminal (de obicei http://localhost:5173).

Alte comenzi:

| Comandă | Ce face |
|---|---|
| `npm run build` | Verifică tipurile și creează versiunea finală în `dist/` |
| `npm test` | Rulează testele simulării |
| `npx tsx tests/balance.ts 40` | Simulează 40 de meciuri între 4 calculatoare și arată câte victorii are fiecare civilizație |

## Joacă online

După ce activezi GitHub Pages (Settings → Pages → Source: **GitHub Actions**), jocul se publică automat
la fiecare push pe `main`, la adresa https://ionutlaca.github.io/empires-chaos/

## Cum se joacă

- Alegi o civilizație; celelalte trei sunt controlate de calculator.
- La fiecare 18 secunde, fiecare castel trimite un val de unități pe cele 3 culoare ale sale:
  două pe marginile hărții, prin colțuri (spre vecini), și unul prin centru (spre baza opusă).
- Unitățile atacă tot ce întâlnesc; castelele se apără singure.
- Valurile cresc puțin cu timpul; diferența dintre imperii o fac upgrade-urile cumpărate cu aur.
- Când un castel cade, armata lui dispare, iar unitățile care mergeau spre el pornesc spre următorul inamic.

### Economia

- Începi cu **200 de aur** și primești **3 aur pe secundă**.
- Fiecare unitate inamică ucisă (de unitățile sau de castelul tău) aduce aur: 5–6 pentru soldați și arcași,
  12 pentru unitățile grele, 15 pentru mașinile de asediu. Distrugerea unui castel aduce 250.
- Aurul se cheltuie în magazinul din panoul lateral:

| Upgrade | Efect | Cost | Nivel maxim |
|---|---|---|---|
| Barracks | Tier 2: o unitate grea pe fiecare culoar la fiecare val. Tier 3: și o mașină de asediu | 450, apoi 1000 | Tier 3 |
| Forged Weapons | +10% daune pentru toate unitățile tale (și cele deja pe hartă) | 100 + 70 × nivel | 10 |
| Tempered Armor | +1 armură pentru toate unitățile tale (și cele deja pe hartă) | 100 + 70 × nivel | 10 |
| Conscription | +1 soldat pe fiecare culoar la fiecare val | 150 + 120 × nivel | 5 |
| Fortify Castle | +25% viață pentru castel (se și repară cu atât) și +20% daune pentru castel | 200 + 120 × nivel | 5 |
| Trade Routes | +1,5 aur pe secundă | 120 + 90 × nivel | 5 |

- Mașinile de asediu sunt lente, dar au rază mare, trag întâi în castele și fac daune de 4 ori mai mari clădirilor.
- Calculatorul cumpără și el upgrade-uri. Fiecare imperiu controlat de calculator are o „personalitate”
  (agresiv, defensiv, economic sau echilibrat), care îi schimbă preferințele.

## Controale

| Ce | Cum |
|---|---|
| Mutarea camerei | Tragi cu mouse-ul (click stânga), **WASD** / săgeți, sau duci mouse-ul la marginea ecranului |
| Zoom | Rotița mouse-ului (pe telefon: ciupit cu două degete) |
| Rotirea camerei | **Q / E** sau tragi cu click dreapta |
| Vederea inițială | **H** |
| Pauză / viteză | **Space** = pauză, **1 / 2 / 3** = viteză 1x / 2x / 4x |

## Civilizații

| Civilizație | Melee | Ranged | Tier 2 (grea) | Tier 3 (asediu) | Specific |
|---|---|---|---|---|---|
| Romans | Legionary | Sagittarius | Equites | Onager | Armură foarte mare |
| Dacians | Falx Warrior | Dacian Archer | Dacian Rider | Wolf Catapult | Daune mari corp la corp |
| Egyptians | Khopesh Warrior | Egyptian Archer | War Chariot | Sun Catapult | Arcași cu rază și daune mai mari |
| Vikings | Berserker | Spear Thrower | Huscarl | Stone Thrower | Viață mare, atac rapid |
| Atlanteans *(TEST)* | Titan Guard | Storm Caller | Leviathan Knight | Tide Engine | Mult prea puternică, doar pentru testare |

**Atlanteans** e o civilizație de test: câștigă un meci în aproximativ un minut (≈12 secunde la viteza 4x),
ca să poți verifica rapid finalul meciului. O poți alege doar tu; calculatorul nu o primește niciodată.

## Structura codului

```
src/
  game/        logica jocului, fără grafică (se poate testa și rula mai repede decât timpul real)
    config.ts  constante: dimensiunea hărții, valuri, castel
    civs.ts    civilizațiile și statisticile unităților
    economy.ts aurul și upgrade-urile (costuri, efecte, texte din magazin)
    ai.ts      calculatorul: personalități și ce upgrade-uri cumpără
    map.ts     pozițiile castelelor și graful de culoare
    sim.ts     simularea: valuri, deplasare, luptă, aur, upgrade-uri, eliminare
  render3d/    desenarea 3D cu Three.js (nu conține logică de joc)
    Renderer3D.ts  scena, luminile, umbrele și bucla de desenare
    camera.ts      camera de tip RTS (mutare, zoom, rotire)
    terrain.ts     terenul, dealurile, culoarele, copacii și pietrele
    castles.ts     castelele (cu ruine când cad), barele de viață și numele
    units.ts       unitățile, animațiile lor, barele de viață și proiectilele
  match.ts     pauză, viteză și pașii ficși ai simulării
  main.ts      meniul, panoul lateral și magazinul (HTML)
tests/         teste (Vitest) și scriptul de echilibrare
```

## Plan

1. **Nucleul jocului:** hartă, culoare, valuri automate, luptă, eliminare *(gata)*
   - **3D:** grafică 3D cu Three.js și cameră tip RTS *(gata, cu modele simple din forme geometrice)*
   - **Modele 3D adevărate** pentru unități și castele
2. **Economia:** aur, magazin, tier-uri de unități, upgrade-uri de atac și armură *(gata)*
3. **AI mai deștept** (reacționează la ce face adversarul) și diferențe mai mari între civilizații
4. **Eroii și turnurile**
5. **Finisare:** grafică, sunete, echilibrare

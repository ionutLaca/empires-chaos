// Constante globale ale jocului. Toate distanțele sunt în unități de lume (pixeli la zoom 1).

// Scara: un pedestraș are cam 15 unități înălțime (≈ 1,8 m), deci o unitate de lume ≈ 12 cm.
// Culoarul are ≈ 10 m lățime, zidul cetății ≈ 4 m înălțime, turnul ≈ 9 m, baraca ≈ 4 m, castelul ≈ 11–14 m.

export const WORLD_SIZE = 1800;
/** Distanța de la marginea lumii până la culoarele de pe margini (și până la castele). */
export const MAP_MARGIN = 230;
export const LANE_WIDTH = 80;
/** Piața rotundă din centrul hărții, unde se întâlnesc culoarele din mijloc. */
export const PLAZA_RADIUS = 110;

/** Pasul fix al simulării (secunde). Simularea rulează la 30 de pași pe secundă, indiferent de FPS. */
export const SIM_DT = 1 / 30;

/**
 * Câte secunde de joc trec într-o secundă adevărată, la viteza 1x. Sub 1, ca mersul și loviturile să se vadă calm.
 * Încetinește tot meciul deodată (unități, valuri, aur, reîncărcări), deci echilibrul nu se schimbă; doar meciul ține
 * mai mult. Pagina și serverul de multiplayer trebuie să aibă aceeași valoare: dacă o schimbi, crește și MP_VERSION
 * (src/net/protocol.ts).
 */
export const PACE = 0.6;

/** Primul val apare după FIRST_WAVE_DELAY secunde, apoi câte unul la fiecare WAVE_INTERVAL. */
export const FIRST_WAVE_DELAY = 3;
export const WAVE_INTERVAL = 18;

export const CASTLE = {
  hp: 3000,
  armor: 4,
  radius: 50,
  damage: 30,
  range: 190,
  attackCooldown: 1.2,
};

/**
 * Cetatea: fiecare culoar care pleacă din castel are o poartă, adică două turnuri de apărare de o parte și de alta a lui
 * și, între ele, pe mijlocul culoarului, baraca din care ies valurile lui (BARRACKS).
 * O cetate se cucerește pe rând, pe oricare culoar: întâi cele două turnuri, apoi baraca dintre ele, apoi castelul.
 * Zid are doar în spate, pe partea fără culoar, între cele două turnuri de acolo (BACK_WALL în map.ts).
 */
export const BASE = {
  /** Cât de departe de castel, pe culoar, stau turnurile porții și baraca dintre ele. */
  gateDistance: 140,
  /** Cât loc de trecere rămâne între baracă și fiecare turn (încap două unități una lângă alta). */
  gatePassage: 26,
  /** Jumătate din grosimea zidului din spate. */
  wallHalfThickness: 5,
  /**
   * Raza terenului bătătorit din jurul cetății, pe care se poate merge (ca pe culoare). Între turnuri și marginea lui
   * trebuie să aibă loc să treacă și cel mai lat erou, cu puțin joc; altfel, cine rămâne între două porți se blochează
   * lângă turnul din drum.
   */
  groundRadius: 194,
  /**
   * Cât timp e un inamic mai aproape de atât de castel (pe terenul cetății sau chiar lângă el), valurile nu mai ies prin
   * fața barăcilor, ci se adună în curte, lângă castel, și apără cetatea înainte să plece.
   */
  siegeRadius: 230,
};

export const TOWER = {
  hp: 1400,
  armor: 5,
  radius: 15,
  damage: 22,
  range: 170,
  attackCooldown: 1.1,
};

/**
 * Barăcile: câte una pe fiecare culoar, între cele două turnuri ale porții. Din ele ies valurile, iar unitățile
 * cumpărate la o baracă vin doar pe culoarul ei. Nu trag, dar pot fi atacate după ce cad turnurile lor, și apără la
 * rândul lor castelul. Pe culoarul uneia distruse, valurile vin mai rar, din castel, și nu mai poate fi trimis eroul:
 * la ea se mai poate face doar reclădirea, scumpă și de durată. Ce s-a cumpărat la ea se păstrează.
 */
export const BARRACKS = {
  hp: 1500,
  armor: 4,
  radius: 26,
  /** Pe culoarul unei barăci distruse pleacă doar unul din atâtea valuri. */
  ruinedWaveEvery: 3,
  /** Aurul pentru reclădirea unei barăci distruse, plătit la început (vine înapoi cu toată viața). */
  rebuildCost: 800,
  /**
   * Cât durează reclădirea (secunde). Inamicii n-o pot opri, dar până la capăt castelul rămâne descoperit: altfel, o
   * baracă dărâmată de departe de mașinile de asediu ar apărea la loc iar și iar, iar castelul n-ar mai putea fi atacat.
   */
  rebuildTime: 45,
};

export const PROJECTILE_SPEED = 420;

/**
 * Cât de tare lovește fiecare clasă de unități clădirile (castelul, turnurile și barăcile).
 * Pedestrașii, arcașii și preoții abia zgârie piatra, deci o cetate rezistă mult în fața lor;
 * cavaleria (șarja) și mai ales mașinile de asediu sunt cele care dărâmă cetățile.
 * Mașinile de asediu au multiplicatorul lor (`buildingMult` din civs.ts), care îl înlocuiește pe acesta.
 */
export const BUILDING_DAMAGE_BY_CLASS = {
  infantry: 0.6,
  archer: 0.35,
  priest: 0.35,
  cavalry: 3,
  siege: 5,
} as const;

/**
 * Abilitatea de apărare a castelului („Castle Wrath”): ucide toate unitățile inamice din jurul cetății
 * și de pe culoarele care pleacă din ea, până la o anumită distanță. Ajunge doar cât să apere baza.
 * În aceeași zonă, „Fortify Castle” îi face mai rezistenți pe soldații care își apără cetatea (`fortifyGuardPerLevel`).
 */
export const CASTLE_WRATH = {
  /** Raza cercului din jurul castelului (terenul cetății și puțin peste). */
  radius: 230,
  /** Cât de departe merge pe fiecare culoar care pleacă din castel (de la centrul castelului). */
  laneReach: 400,
  /** Secunde între două folosiri. */
  cooldown: 120,
  /** Prima folosire e posibilă după atâtea secunde de joc. */
  firstReady: 60,
  // Eroii inamici nu mor pe loc: pierd MAX_UNIT_HP (civs.ts), viața celei mai rezistente unități obișnuite.
};

/**
 * Abilitatea „Reinforcements”: un val în plus, gratuit, trimis imediat pe toate culoarele (unde baraca e distrusă,
 * din castel, fără să schimbe rândul valurilor rare de acolo); se reîncarcă mai repede decât Castle Wrath.
 */
export const REINFORCEMENTS = {
  /** Secunde între două folosiri. */
  cooldown: 60,
  /** Prima folosire e posibilă după atâtea secunde de joc. */
  firstReady: 30,
};

/**
 * „Victory Monument”: când un imperiu o ia mult înaintea celorlalți, în spatele castelului lui se ridică un monument,
 * iar unitățile lui (și eroul) aduc mai mult aur celui care le ucide. Departajarea se face după tot aurul câștigat
 * de la începutul meciului (venit și recompense), comparat cu al doilea imperiu încă în joc.
 */
export const MONUMENT = {
  /** Înainte de atât (secunde de joc) nu se ridică niciun monument: la început diferențele sunt doar noroc. */
  startAfter: 120,
  /** Cât de des (secunde de joc) se verifică cine e prea bun. */
  checkEvery: 5,
  /** De câte ori mai mult aur câștigat decât al doilea imperiu, pentru nivelele 1, 2 și 3 ale monumentului. */
  ratios: [1.3, 1.6, 2],
  /** Și cel puțin atâta aur în plus față de al doilea (ca să nu conteze diferențele mici). */
  minLead: 800,
  /** Un nivel cade doar când avansul scade sub prag minus atât (ca monumentul să nu apară și să dispară întruna). */
  hysteresis: 0.1,
  /** Cât aur în plus aduce fiecare unitate a lui, pe nivel de monument (0.5 = +50%). */
  bountyPerLevel: 0.5,
};

/** Poziția jucătorului uman: 0 = sus, 1 = dreapta, 2 = jos, 3 = stânga. */
export const HUMAN_SLOT = 2;

/** Câți soldați de fiecare fel aduce un val pe un culoar, înainte de upgrade-uri. */
export interface WaveComposition {
  melee: number;
  ranged: number;
  priest: number;
}

/**
 * Câte unități pe culoar are un val, în funcție de numărul valului (0, 1, 2, ...).
 * Creșterea de bază e mică: diferențele vin din upgrade-urile cumpărate cu aur
 * (Conscription adaugă soldați, Barracks adaugă unități grele și mașini de asediu).
 */
export function waveComposition(wave: number): WaveComposition {
  return {
    melee: Math.min(3 + Math.floor(wave / 4), 8),
    ranged: Math.min(2 + Math.floor(wave / 6), 5),
    // Un singur preot, la orice val: mai mulți vin doar din Conscription.
    priest: 1,
  };
}

// Constante globale ale jocului. Toate distanțele sunt în unități de lume (pixeli la zoom 1).

// Scara: un pedestraș are cam 15 unități înălțime (≈ 1,8 m), deci o unitate de lume ≈ 12 cm.
// Culoarul are ≈ 10 m lățime, zidul cetății ≈ 4 m înălțime, turnul ≈ 9 m, donjonul ≈ 16 m.

export const WORLD_SIZE = 1800;
/** Distanța de la marginea lumii până la culoarele de pe margini (și până la castele). */
export const MAP_MARGIN = 230;
export const LANE_WIDTH = 80;
/** Piața rotundă din centrul hărții, unde se întâlnesc culoarele din mijloc. */
export const PLAZA_RADIUS = 110;

/** Pasul fix al simulării (secunde). Simularea rulează la 30 de pași pe secundă, indiferent de FPS. */
export const SIM_DT = 1 / 30;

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
 * Cetatea: zidul din jurul castelului, cu câte o poartă pentru fiecare culoar.
 * Fiecare poartă e păzită de două turnuri de apărare, în fața zidului, de o parte și de alta a culoarului.
 * Castelul nu poate fi atacat cât timp toate porțile sunt închise (adică fiecare poartă mai are cel puțin un turn).
 */
export const BASE = {
  /** Raza zidului (de la centrul castelului). */
  wallRadius: 120,
  /** Jumătate din grosimea zidului. */
  wallHalfThickness: 5,
  /** Raza terenului bătătorit din jurul cetății, pe care se poate merge (ca pe culoare). */
  groundRadius: 190,
  /** Cât de departe de zid, pe culoar, stau turnurile porții. */
  towerAhead: 30,
};

export const TOWER = {
  hp: 1400,
  armor: 5,
  radius: 15,
  damage: 22,
  range: 170,
  attackCooldown: 1.1,
};

export const PROJECTILE_SPEED = 420;

/**
 * Cât de tare lovește fiecare clasă de unități clădirile (castelul și turnurile).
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

/** Abilitatea „Reinforcements”: un val în plus, gratuit, trimis imediat; se reîncarcă mai repede decât Castle Wrath. */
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

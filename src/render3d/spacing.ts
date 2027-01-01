import { WORLD_SIZE } from '../game/config';
import { SpatialGrid } from '../game/spatial';

/** Cât de repede se depărtează două modele care intră unul în altul, respectiv cât de repede revin la locul lor (pe secundă). */
const PUSH = 14;
const RETURN = 0.7;
/** Cât poate fi mutată pe ecran o unitate, peste jumătatea lungimii ei: într-o grămadă, cei din mijloc au de mers mai departe. */
const FARTHEST = 10;
/** Loc liber în jurul fiecărui model. */
const MARGIN = 1.2;
/** Un soldat nu ocupă mai puțin de atât, oricât ar fi de subțire: astfel, cel din față nu îl acoperă pe cel din spate. */
const LEAST = 4;
/** Cine s-a oprit își mai găsește locul atâtea secunde, apoi stă înfipt: ocolesc ceilalți (vezi și separate din sim.ts). */
const SETTLED = 0.8;
/** De câte ori mai greu se dă la o parte cine s-a oprit deja, față de cine vine. */
const STEADY = 40;

/** O unitate pe sol, ca elipsă: cât e de lungă și de lată (jumătăți), încotro privește și unde se desenează. */
export interface Body {
  id: number;
  /** Locul din simulare. */
  readonly at: { x: number; y: number };
  /** Cât e mutată pe ecran față de locul din simulare. */
  dx: number;
  dy: number;
  /** Locul de pe ecran. */
  x: number;
  y: number;
  heading: number;
  long: number;
  wide: number;
  /** De câte secunde stă pe loc (0 = merge). */
  still: number;
}

/** O clădire pe sol: un dreptunghi (jumătățile laturilor), cu fața spre `heading`. */
export interface Solid {
  x: number;
  y: number;
  heading: number;
  long: number;
  wide: number;
}

/**
 * Depărtează pe ecran modelele care ar intra unele în altele. În simulare, unitățile sunt cercuri mici, care stau la 7-13
 * unități una de alta, iar clădirile sunt și ele cercuri; caii, carele și mașinile de asediu sunt mai lungi de atât, iar
 * clădirile au colțuri. Se schimbă doar desenul, lin și cu câteva unități: pozițiile din simulare, distanțele de atac și
 * multiplayerul rămân la fel. Ca în simulare, nimeni nu împinge pe cine stă pe loc: se dă la o parte cel care vine.
 */
export class Spacing {
  private readonly grid = new SpatialGrid<Body>(WORLD_SIZE, 40);
  private readonly bodies: Body[] = [];
  private longest = 0;

  /** Începe un cadru nou, fără nicio unitate. */
  begin(): void {
    this.bodies.length = 0;
    this.longest = 0;
    this.grid.clear();
  }

  add(b: Body): void {
    b.x = b.at.x + b.dx;
    b.y = b.at.y + b.dy;
    this.bodies.push(b);
    this.grid.insert(b);
    this.longest = Math.max(this.longest, b.long);
  }

  /** Mută unitățile (`x`, `y`) pentru cadrul de acum; `solids`: clădirile prin care nu trec. */
  settle(dt: number, solids: Solid[]): void {
    if (dt <= 0) return;
    const keep = Math.exp(-dt * RETURN);
    const give = 1 - Math.exp(-dt * PUSH);
    for (const b of this.bodies) {
      this.grid.query(b.x, b.y, reach(b.long) + reach(this.longest), (o) => {
        if (o.id <= b.id) return;
        let dx = o.x - b.x;
        let dy = o.y - b.y;
        let d = Math.hypot(dx, dy);
        if (d < 0.01) {
          dx = Math.cos(b.id);
          dy = Math.sin(b.id);
          d = 1;
        }
        dx /= d;
        dy /= d;
        const deep = extent(b, dx, dy) + extent(o, dx, dy) - d;
        if (deep <= 0) return;
        const loose = 1 - Math.min(b.still, o.still) / SETTLED;
        if (loose <= 0) return;
        const mine = weight(o) / (weight(o) + weight(b));
        const push = deep * give * loose;
        b.x -= dx * push * mine;
        b.y -= dy * push * mine;
        o.x += dx * push * (1 - mine);
        o.y += dy * push * (1 - mine);
      });
    }
    for (const s of solids) {
      const cos = Math.cos(s.heading);
      const sin = Math.sin(s.heading);
      this.grid.query(s.x, s.y, Math.hypot(s.long, s.wide) + LEAST, (b) => {
        const dx = b.x - s.x;
        const dy = b.y - s.y;
        const along = dx * cos + dy * sin;
        const across = dy * cos - dx * sin;
        const deepLong = s.long + LEAST - Math.abs(along);
        const deepWide = s.wide + LEAST - Math.abs(across);
        if (deepLong <= 0 || deepWide <= 0) return;
        // Iese pe latura cea mai apropiată.
        const out = give * (deepLong < deepWide ? deepLong * Math.sign(along) : deepWide * Math.sign(across));
        b.x += out * (deepLong < deepWide ? cos : -sin);
        b.y += out * (deepLong < deepWide ? sin : cos);
      });
    }
    for (const b of this.bodies) {
      // Se întoarce la locul din simulare doar din mers: cine stă pe loc nu alunecă.
      const hold = b.still > 0 ? 1 : keep;
      b.dx = (b.x - b.at.x) * hold;
      b.dy = (b.y - b.at.y) * hold;
      const far = Math.hypot(b.dx, b.dy);
      const most = reach(b.long) + FARTHEST;
      if (far > most) {
        b.dx *= most / far;
        b.dy *= most / far;
      }
      b.x = b.at.x + b.dx;
      b.y = b.at.y + b.dy;
    }
  }
}

const reach = (half: number) => Math.max(half, LEAST) + MARGIN;

/** Cât de greu se dă la o parte: soldații îi fac loc carului, iar cine vine îi ocolește pe cei care s-au oprit. */
const weight = (b: Body) => b.long * b.wide * (1 + (STEADY * Math.min(b.still, SETTLED)) / SETTLED);

/** Cât se întinde elipsa unei unități spre direcția dată. */
function extent(b: Body, dx: number, dy: number): number {
  const long = reach(b.long);
  const wide = reach(b.wide);
  const along = dx * Math.cos(b.heading) + dy * Math.sin(b.heading);
  return (long * wide) / Math.sqrt((wide * along) ** 2 + long ** 2 * (1 - along ** 2));
}

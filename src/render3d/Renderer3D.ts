import * as THREE from 'three';
import type { FortressBuilding } from '../fortress';
import type { MatchLike } from '../match';
import { BuildingPicker } from './buildingPicker';
import { RtsCamera } from './camera';
import { CastleView } from './castles';
import { Eye } from './models/eye';
import { readCiv, withModels } from './models/library';
import { readNature } from './models/nature';
import { PRANK_TEXT, PrankText } from './prank';
import { TerrainView } from './terrain';
import { UnitsView } from './units';
import { WrathEffect } from './wrath';
import { HeroFx } from './heroFx';
import { SpellFx } from './spellFx';
import { PostEffects } from './effects';
import type { HeroAbility } from '../game/heroes';

/**
 * Desenează meciul în 3D cu Three.js. Nu conține logică de joc: la fiecare cadru
 * avansează simularea (prin MatchController) și apoi îi desenează starea.
 */
export class Renderer3D {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly rts: RtsCamera;
  /** Ce se vede în cadrul acesta (pentru modelele detaliate). */
  private readonly eye = new Eye();
  private readonly terrain = new TerrainView(this.eye);
  private readonly castles: CastleView[];
  private readonly units: UnitsView;
  private readonly wrath: WrathEffect[];
  /** Alegerea clădirilor tale de pe hartă; null în modul spectator (n-ai clădiri). */
  private readonly picker: BuildingPicker | null;
  private readonly heroFx = new HeroFx();
  private readonly spellFx: SpellFx;
  private readonly prank: PrankText | null = PRANK_TEXT ? new PrankText(PRANK_TEXT) : null;
  /** Strălucirea, culorile și vigneta de după randare (se pot opri din setări). */
  readonly effects: PostEffects;
  private readonly resizeObserver: ResizeObserver;
  private frameId = 0;
  /** Câți pixeli are harta pe înălțime. */
  private height = 1;
  /** Se văd (sau se descarcă) modelele istorice. */
  private detailed = false;
  private lastNow = performance.now();
  /** Momentul de joc desenat în cadrul trecut. */
  private lastViewTime: number;

  constructor(
    private readonly container: HTMLElement,
    private readonly match: MatchLike,
    /** Textul de lângă numele civilizației pe castel (de ex. „You” sau numele jucătorului). */
    tag: (slot: number) => string = (slot) => (slot === match.localSlot ? 'You' : ''),
    /** Camera pornește de la toată harta și coboară singură la castelul tău. */
    intro = false,
    /** Jucătorul a apăsat una din clădirile lui (castelul sau o baracă). */
    onPick: (building: FortressBuilding) => void = () => {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Zidurile unei barăci care se reclădește sunt tăiate la înălțimea la care s-a ajuns (BuildingSite din castles.ts).
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.classList.add('game-canvas');
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x9cc3e0);
    this.scene.fog = new THREE.Fog(0x9cc3e0, 3200, 6000);

    const hemi = new THREE.HemisphereLight(0xe8f2ff, 0x4d5a33, 1.6);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
    sun.position.set(-780, 1350, 570);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    const sc = sun.shadow.camera;
    sc.left = -1200;
    sc.right = 1200;
    sc.top = 1200;
    sc.bottom = -1200;
    sc.near = 150;
    sc.far = 3600;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.6;
    this.scene.add(hemi, sun);

    this.scene.add(this.terrain.group);
    this.castles = match.sim.players.map((p) => new CastleView(p, p.slot === match.localSlot, tag(p.slot), this.eye));
    for (const c of this.castles) this.scene.add(c.group);
    this.units = new UnitsView(match.sim, this.eye, match.localSlot);
    this.scene.add(this.units.group);
    this.wrath = match.sim.players.map((p) => new WrathEffect(p));
    for (const w of this.wrath) this.scene.add(w.group);
    this.scene.add(this.heroFx.group);
    this.spellFx = new SpellFx(match.sim, (b) => this.castles[b.owner].roofOf(b), (t) => this.units.seen(t));
    this.scene.add(this.spellFx.group);
    if (this.prank) this.scene.add(this.prank.mesh);

    this.rts = new RtsCamera(this.renderer.domElement, match.localSlot, intro);
    this.effects = new PostEffects(this.renderer, this.scene, this.rts.camera);
    this.picker = match.localSlot >= 0 ? new BuildingPicker(match.sim.players[match.localSlot]) : null;
    if (this.picker) this.listenForPicks(this.picker, onPick);
    this.lastViewTime = match.viewTime;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.frameId = requestAnimationFrame(this.frame);
  }

  /**
   * Modelele istorice (true) sau formele simple, desenate din cod (false). Modelele se descarcă separat: până vin,
   * meciul se vede cu formele simple. Se poate schimba oricând, și în timpul meciului.
   */
  setDetailed(on: boolean): void {
    if (on === this.detailed) return;
    this.detailed = on;
    if (!on) {
      this.terrain.useModels(null);
      for (const c of this.castles) c.useModels(null);
      this.units.army.clear();
      return;
    }
    withModels('harta', readNature, (nature) => this.detailed && this.terrain.useModels(nature));
    for (const civ of new Set(this.match.sim.players.map((p) => p.civ.id))) {
      withModels(civ, readCiv, ({ buildings, soldiers }) => {
        if (!this.detailed) return;
        for (const c of this.castles) if (c.civ === civ) c.useModels(buildings);
        this.units.army.use(civ, soldiers);
      });
    }
  }

  /** Ce a făcut deja jucătorul cu zoomul (vezi RtsCamera): pentru indicațiile de pe hartă. */
  get zoomedOut(): boolean {
    return this.rts.zoomedOut;
  }

  get cameBack(): boolean {
    return this.rts.cameBack;
  }

  /** Readuce camera „acasă”, ca tasta H. */
  resetCamera(): void {
    this.rts.reset();
  }

  /** Click (sau atingere) pe o clădire proprie: o alege. O tragere a hărții sau două degete nu aleg nimic. */
  private listenForPicks(picker: BuildingPicker, onPick: (building: FortressBuilding) => void): void {
    this.scene.add(picker.group);
    const canvas = this.renderer.domElement;
    const under = (e: MouseEvent) => picker.at(e.clientX, e.clientY, this.rts.camera, canvas.getBoundingClientRect());
    canvas.addEventListener('click', (e) => {
      const building = this.rts.dragged ? null : under(e);
      if (building !== null) onPick(building);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      const building = e.buttons === 0 ? under(e) : null;
      picker.hover(building);
      canvas.classList.toggle('over-building', building !== null);
    });
    canvas.addEventListener('pointerleave', () => picker.hover(null));
  }

  /** Arată pe hartă ce clădire e aleasă în panou. */
  selectBuilding(building: FortressBuilding): void {
    this.picker?.select(building);
  }

  /** La primul meci: inele la toate clădirile tale, până alegi una. */
  hintBuildings(on: boolean): void {
    this.picker?.hint(on);
  }

  /** Efectul abilității „Castle Wrath” a unui castel. */
  showWrath(slot: number): void {
    this.wrath[slot]?.play();
    if (slot === this.match.localSlot) this.rts.shake(0.45, 0.5);
  }

  /** Scutură camera (de exemplu când cade un castel). */
  shake(strength: number, seconds?: number): void {
    this.rts.shake(strength, seconds);
  }

  /** WebGLRenderer-ul (pentru panoul de debug: statistici de randare). */
  get gl(): THREE.WebGLRenderer {
    return this.renderer;
  }

  /** Umbrele soarelui (panoul de debug le poate opri, ca să vezi cât costă). */
  setShadows(on: boolean): void {
    this.renderer.shadowMap.enabled = on;
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => (m.needsUpdate = true));
    });
  }

  /** Rezoluția de randare: 1 = cea a ecranului (plafonată la 2), mai puțin = mai rapid și mai neclar. */
  setResolution(scale: number): void {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * scale);
    this.resize();
  }

  /** Efectul unei abilități de erou, centrat în (x, y) (coordonatele simulării). */
  showHeroAbility(ability: HeroAbility, x: number, y: number): void {
    this.heroFx.play(ability, x, y);
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.setDetailed(false);
    this.effects.dispose();
    this.heroFx.dispose();
    this.spellFx.dispose();
    this.prank?.dispose();
    for (const w of this.wrath) w.dispose();
    this.resizeObserver.disconnect();
    this.rts.dispose();
    for (const c of this.castles) c.dispose();
    this.units.dispose();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize(): void {
    const w = this.container.clientWidth || 1;
    const h = (this.height = this.container.clientHeight || 1);
    this.renderer.setSize(w, h);
    this.effects.setSize(w, h);
    this.rts.setAspect(w / h);
  }

  private frame = (now: number): void => {
    this.frameId = requestAnimationFrame(this.frame);
    const realDt = Math.min(0.1, (now - this.lastNow) / 1000);
    this.lastNow = now;

    this.match.advance(now);
    // Animațiile urmează timpul jocului: stau pe pauză și merg mai repede la 2x / 4x.
    // După final simularea se oprește, dar lăsăm animațiile (castelul care se prăbușește) să se termine.
    const { viewTime } = this.match;
    const animDt = this.match.sim.isOver ? realDt : viewTime - this.lastViewTime;
    this.lastViewTime = viewTime;

    this.rts.update(realDt);
    this.eye.look(this.rts.camera, this.height);
    for (const c of this.castles) c.update(animDt, viewTime);
    this.units.update(animDt, this.rts.camera, viewTime, this.castles.flatMap((c) => c.solids));
    for (const w of this.wrath) w.update(realDt);
    this.picker?.update(realDt, this.eye.signs);
    this.heroFx.update(realDt);
    this.spellFx.update(animDt, viewTime, this.rts.camera);
    this.prank?.update(viewTime);
    this.effects.render();
    this.onFrame?.();
  };

  /** Apelat după fiecare cadru desenat (panoul de debug numără cadrele pe secundă). */
  onFrame: (() => void) | null = null;
}

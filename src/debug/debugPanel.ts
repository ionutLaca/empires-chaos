import GUI from 'lil-gui';
import Stats from 'stats-gl';
import type { AudioEngine } from '../audio/audio';
import { SOUND_IDS } from '../audio/sfx';
import type { MatchLike } from '../match';
import { FX_SETTINGS } from '../render3d/effects';
import type { Renderer3D } from '../render3d/Renderer3D';
import { SLOT_NAMES } from '../net/protocol';

/** Ce îi dă jocul panoului: meciul de acum, grafica și sunetul. */
export interface DebugHost {
  match(): MatchLike | null;
  renderer(): Renderer3D | null;
  /** true în multiplayer: acolo serverul are autoritatea, deci comenzile de test sunt oprite. */
  online(): boolean;
  audio: AudioEngine;
}

/**
 * Panoul de debug și test (se deschide cu `?debug` în adresă sau din Settings → Debug panel).
 * Se încarcă separat, doar când e cerut, ca jucătorii obișnuiți să nu descarce nimic în plus.
 * - Performance: cadre pe secundă, timpul pe procesor și pe placa video (stats-gl), rezoluție, umbre, efecte.
 * - Match: aur, valul următor, viteză mare, turnuri și castele dărâmate, formațiile, eroul (doar singleplayer).
 * - Effects: reglajele strălucirii și ale culorilor, pe loc.
 * - Sound: fiecare efect sonor, ca să-l auzi fără să aștepți evenimentul în meci.
 */
export class DebugPanel {
  private readonly gui = new GUI({ title: 'Debug' });
  /** stats-gl se leagă de un singur renderer, deci la fiecare meci nou facem altul. */
  private stats = DebugPanel.makeStats();
  private statsFor: Renderer3D | null = null;
  private readonly matchFolder: GUI;
  private readonly state = {
    showStats: true,
    resolution: 1,
    shadows: true,
    speed: 1,
    enemy: 0,
  };
  /** Ce a desenat placa video în ultimul cadru (toate trecerile: scena, umbrele, efectele). */
  private readonly drawn = { calls: 0, triangles: 0 };

  constructor(private readonly host: DebugHost) {
    this.gui.domElement.classList.add('debug-gui');
    // Pe telefon, panoul pornește strâns (doar titlul), ca să nu acopere harta.
    if (window.innerWidth < 760) this.gui.close();
    const perf = this.gui.addFolder('Performance');
    perf.add(this.state, 'showStats').name('FPS / CPU / GPU').onChange(() => this.showStats());
    perf
      .add(this.state, 'resolution', 0.4, 1, 0.05)
      .name('Resolution')
      .onChange((v: number) => host.renderer()?.setResolution(v));
    perf
      .add(this.state, 'shadows')
      .name('Shadows')
      .onChange((v: boolean) => host.renderer()?.setShadows(v));
    perf.add(this.drawn, 'calls').name('Draw calls').disable().listen();
    perf.add(this.drawn, 'triangles').name('Triangles').disable().listen();

    this.matchFolder = this.gui.addFolder('Match (single player)');
    const m = this.matchFolder;
    const local = () => {
      const match = host.match();
      return match && !host.online() ? match : null;
    };
    const mine = () => {
      const match = local();
      return match && match.localSlot >= 0 ? match.sim.players[match.localSlot] : undefined;
    };
    m.add({ gold: () => mine() && (mine()!.gold += 1000) }, 'gold').name('+1000 gold');
    m.add({ wave: () => local() && (local()!.sim.nextWaveAt = local()!.sim.time) }, 'wave').name('Next wave now');
    m.add(this.state, 'speed', [0.5, 1, 2, 4, 8, 16, 32])
      .name('Speed')
      .onChange((v: number) => {
        const match = local();
        if (match) match.speed = v;
      });
    m.add(
      {
        ready: () => {
          const p = mine();
          if (!p) return;
          const t = local()!.sim.time;
          p.wrathReadyAt = t;
          p.reinforceReadyAt = t;
          for (const h of p.heroes) h.readyAt = t;
        },
      },
      'ready',
    ).name('Abilities + heroes ready');
    m.add({ lvl: () => mine() && local()!.sim.debugHeroLevel(mine()!.slot, 0) }, 'lvl').name('Hero 1 +1 level');
    m.add({ lvl: () => mine() && local()!.sim.debugHeroLevel(mine()!.slot, 1) }, 'lvl').name('Hero 2 +1 level');
    m.add({ f: () => local()?.sim.debugFormations() }, 'f').name('Battle Formations now');
    // Pozițiile de pe hartă (în singleplayer tu ești South).
    m.add(this.state, 'enemy', Object.fromEntries(SLOT_NAMES.map((n, i) => [n, i]))).name('Enemy');
    m.add({ t: () => this.destroyEnemy('tower') }, 't').name('Destroy enemy tower');
    m.add({ b: () => this.destroyEnemy('barracks') }, 'b').name('Destroy enemy barracks');
    m.add({ c: () => this.destroyEnemy('castle') }, 'c').name('Destroy enemy castle');
    m.add({ mine: () => this.destroyMyBarracks() }, 'mine').name('Destroy my barracks');
    m.add({ win: () => this.winNow() }, 'win').name('Win now');
    m.add(
      {
        lose: () => {
          const match = local();
          const p = mine();
          if (!match || match.sim.isOver || !p?.castle.alive) return;
          const by = match.sim.aliveSlots().find((s) => s !== p.slot) ?? 1;
          match.sim.debugDestroy(p.castle, by);
        },
      },
      'lose',
    ).name('Lose now');

    const fx = this.gui.addFolder('Visual effects');
    fx.close();
    const refresh = () => host.renderer()?.effects.refresh();
    fx.add(FX_SETTINGS, 'bloomStrength', 0, 2, 0.05).name('Glow strength').onChange(refresh);
    fx.add(FX_SETTINGS, 'bloomRadius', 0, 1, 0.05).name('Glow radius').onChange(refresh);
    fx.add(FX_SETTINGS, 'bloomThreshold', 0, 2, 0.05).name('Glow threshold').onChange(refresh);
    fx.add(FX_SETTINGS, 'bloomScale', 0.25, 1, 0.05).name('Glow resolution').onChange(refresh);
    fx.add(FX_SETTINGS, 'vignette', 0, 1, 0.02).name('Vignette').onChange(refresh);
    fx.add(FX_SETTINGS, 'saturation', 0, 2, 0.02).name('Saturation').onChange(refresh);
    fx.add(FX_SETTINGS, 'contrast', 0.5, 1.5, 0.02).name('Contrast').onChange(refresh);
    fx.add({ s: () => host.renderer()?.shake(1, 0.9) }, 's').name('Camera shake');

    const snd = this.gui.addFolder('Sound');
    snd.close();
    for (const id of SOUND_IDS) snd.add({ [id]: () => host.audio.play(id) }, id).name(`Play: ${id}`);

    this.attach();
  }

  /** Leagă panoul de meciul de acum (după fiecare meci nou: alt Renderer3D). Apelat la fiecare actualizare a HUD-ului. */
  attach(): void {
    const r = this.host.renderer();
    this.matchFolder.domElement.style.opacity = this.host.online() ? '0.4' : '';
    if (r === this.statsFor) return;
    this.statsFor = r;
    if (!r) return;
    this.stats.dom.remove();
    this.stats = DebugPanel.makeStats();
    this.showStats();
    document.body.appendChild(this.stats.dom);
    void this.stats.init(r.gl);
    // Numărăm tot ce se desenează într-un cadru, nu doar ultima trecere a efectelor.
    const info = r.gl.info;
    info.autoReset = false;
    r.onFrame = () => {
      this.stats.update();
      this.drawn.calls = info.render.calls;
      this.drawn.triangles = info.render.triangles;
      info.reset();
    };
    if (this.state.resolution !== 1) r.setResolution(this.state.resolution);
    if (!this.state.shadows) r.setShadows(false);
    const match = this.host.match();
    if (match && !this.host.online()) this.state.speed = match.speed;
    this.gui.controllersRecursive().forEach((c) => c.updateDisplay());
  }

  private static makeStats(): Stats {
    const s = new Stats({ trackGPU: true, logsPerSecond: 4, samplesLog: 40, samplesGraph: 10, precision: 1 });
    s.dom.classList.add('debug-stats');
    return s;
  }

  private showStats(): void {
    this.stats.dom.style.display = this.state.showStats ? '' : 'none';
  }

  private destroyEnemy(kind: 'tower' | 'barracks' | 'castle'): void {
    const match = this.host.match();
    if (!match || this.host.online()) return;
    const sim = match.sim;
    if (sim.isOver) return;
    const by = match.localSlot >= 0 ? match.localSlot : 0;
    const enemy = sim.players[this.state.enemy];
    if (!enemy || enemy.slot === by) return;
    const target = { tower: enemy.towers, barracks: enemy.barracks, castle: [enemy.castle] }[kind].find((x) => x.alive);
    if (target) sim.debugDestroy(target, by);
  }

  /** Dărâmă una dintre barăcile tale, ca să încerci reclădirea ei. */
  private destroyMyBarracks(): void {
    const match = this.host.match();
    if (!match || this.host.online() || match.localSlot < 0 || match.sim.isOver) return;
    const b = match.sim.players[match.localSlot].barracks.find((x) => x.alive);
    if (b) match.sim.debugDestroy(b, b.lane);
  }

  private winNow(): void {
    const match = this.host.match();
    if (!match || this.host.online() || match.localSlot < 0) return;
    for (const p of match.sim.players) {
      if (p.slot !== match.localSlot && p.castle.alive && !match.sim.isOver) match.sim.debugDestroy(p.castle, match.localSlot);
    }
  }
}

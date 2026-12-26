import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/**
 * Reglajele efectelor de după randare (postprocessing). Le poate schimba panoul de debug, ca să vezi pe loc
 * cum arată; valorile de aici sunt cele din joc.
 */
export const FX_SETTINGS = {
  /** Strălucirea (bloom): doar ce e mai luminos decât `bloomThreshold` strălucește (efectele, focul, proiectilele). */
  bloomStrength: 0.6,
  bloomRadius: 0.45,
  bloomThreshold: 1.0,
  /** Bloom-ul se calculează la o fracțiune din rezoluție: e oricum neclar, iar pe telefon contează viteza. */
  bloomScale: 0.5,
  /** Colțurile ecranului puțin mai întunecate (vignetă), ca privirea să meargă spre mijloc. */
  vignette: 0.28,
  /** Saturația și contrastul culorilor (1 = neschimbat). */
  saturation: 1.12,
  contrast: 1.06,
};

/**
 * Culorile peste 1 (în spațiul liniar) trec de pragul bloom-ului: așa strălucesc doar efectele alese
 * (de exemplu focul din Castle Wrath), nu și cerul sau iarba luminată de soare. Cu efectele oprite, factorul
 * e 1, ca focul să arate ca înainte (altfel ar ieși aproape alb).
 */
const GLOW = 1.7;
let glowFactor = GLOW;

/** Culoarea unui efect care strălucește (o culoare nouă, mai luminoasă cât timp efectele sunt pornite). */
export function glowColor(hex: THREE.ColorRepresentation): THREE.Color {
  return new THREE.Color(hex).multiplyScalar(glowFactor);
}

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    vignette: { value: FX_SETTINGS.vignette },
    saturation: { value: FX_SETTINGS.saturation },
    contrast: { value: FX_SETTINGS.contrast },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float vignette;
    uniform float saturation;
    uniform float contrast;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      c.rgb = mix(vec3(l), c.rgb, saturation);
      c.rgb = (c.rgb - 0.5) * contrast + 0.5;
      vec2 d = vUv - 0.5;
      c.rgb *= 1.0 - vignette * smoothstep(0.25, 0.85, dot(d, d) * 2.0);
      gl_FragColor = vec4(clamp(c.rgb, 0.0, 1.0), c.a);
    }`,
};

/**
 * Efectele de după randare: strălucire (bloom), culori puțin mai vii și vignetă. Se pot opri din setări
 * (pe telefoane slabe); atunci scena se desenează direct, ca înainte.
 */
export class PostEffects {
  private on = true;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly grade: ShaderPass;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {
    // Ținta de randare cu antialiasing (MSAA): fără ea, marginile ar fi zimțate când efectele sunt pornite.
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    // Pe telefon, 2 eșantioane în loc de 4: aproape la fel de netede, cu jumătate din memorie.
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: touch ? 2 : 4 });
    this.composer = new EffectComposer(renderer, target);
    // Doar scena se desenează în prima țintă; a doua primește imaginea deja netedă, deci n-are nevoie de MSAA.
    this.composer.renderTarget2.samples = 0;
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), FX_SETTINGS.bloomStrength, FX_SETTINGS.bloomRadius, FX_SETTINGS.bloomThreshold);
    const setBloomSize = this.bloom.setSize.bind(this.bloom);
    this.bloom.setSize = (w: number, h: number) => setBloomSize(Math.max(1, w * FX_SETTINGS.bloomScale), Math.max(1, h * FX_SETTINGS.bloomScale));
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
  }

  get enabled(): boolean {
    return this.on;
  }

  set enabled(v: boolean) {
    this.on = v;
    glowFactor = v ? GLOW : 1;
  }

  setSize(w: number, h: number): void {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  /** Aplică reglajele din FX_SETTINGS (după ce le-a schimbat panoul de debug). */
  refresh(): void {
    this.bloom.strength = FX_SETTINGS.bloomStrength;
    this.bloom.radius = FX_SETTINGS.bloomRadius;
    this.bloom.threshold = FX_SETTINGS.bloomThreshold;
    const u = this.grade.uniforms;
    u.vignette.value = FX_SETTINGS.vignette;
    u.saturation.value = FX_SETTINGS.saturation;
    u.contrast.value = FX_SETTINGS.contrast;
    const size = this.renderer.getSize(new THREE.Vector2());
    this.setSize(size.x, size.y);
  }

  render(): void {
    if (this.on) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.bloom.dispose();
    this.composer.dispose();
  }
}

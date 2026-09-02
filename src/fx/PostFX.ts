/**
 * PostFX – Render → dezentes Bloom → Vignette/Chroma/Puls-Shader → OutputPass (Tonemapping + sRGB).
 * pulse(): kurzer Screen-Shake mit verstärkter chromatischer Aberration, klingt exponentiell ab.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { IPostFX } from '../core/contracts';

const MAX_PIXEL_RATIO = 2;
/** Abklingrate des Pulses (pro Sekunde, exponentiell) */
const PULSE_DECAY = 7;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uPulse;
uniform float uTime;
uniform float uAspect;
uniform float uVignette;
uniform float uAberration;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  // Screen-Shake: kleiner UV-Offset aus Rauschen, skaliert mit Puls
  float shake = uPulse * 0.012;
  vec2 jitter = vec2(
    hash(vec2(uTime * 61.0, 1.0)) - 0.5,
    hash(vec2(uTime * 73.0, 7.0)) - 0.5
  ) * shake;
  vec2 uv = vUv + jitter;

  // Chromatische Aberration radial zur Bildmitte
  vec2 centered = uv - 0.5;
  centered.x *= uAspect;
  float dist = length(centered);
  vec2 dir = dist > 0.0001 ? normalize(uv - 0.5) : vec2(0.0);
  float amount = (uAberration + uPulse * 0.018) * dist;
  float r = texture2D(tDiffuse, uv + dir * amount).r;
  float g = texture2D(tDiffuse, uv).g;
  float b = texture2D(tDiffuse, uv - dir * amount).b;
  vec3 col = vec3(r, g, b);

  // Vignette
  float vig = smoothstep(0.95, 0.35, dist * (1.0 + uVignette * 0.4));
  col *= mix(1.0 - uVignette, 1.0, vig);

  // Kurzer Weiß-Flash beim Puls
  col += uPulse * 0.06;

  gl_FragColor = vec4(col, 1.0);
}`;

interface FxUniforms {
  tDiffuse: THREE.IUniform<THREE.Texture | null>;
  uPulse: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
  uAspect: THREE.IUniform<number>;
  uVignette: THREE.IUniform<number>;
  uAberration: THREE.IUniform<number>;
}

export class PostFX implements IPostFX {
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly uniforms: FxUniforms;
  private pulseValue = 0;
  private time = 0;
  private enabled = true;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {
    const size = renderer.getSize(new THREE.Vector2());
    this.composer = new EffectComposer(renderer);
    this.composer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    this.composer.setSize(size.x, size.y);

    this.composer.addPass(new RenderPass(scene, camera));

    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.35, 0.4, 0.85);
    this.composer.addPass(this.bloom);

    this.uniforms = {
      tDiffuse: { value: null },
      uPulse: { value: 0 },
      uTime: { value: 0 },
      uAspect: { value: size.x / Math.max(1, size.y) },
      uVignette: { value: 0.42 },
      uAberration: { value: 0.0012 },
    };
    const fxPass = new ShaderPass({ uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT });
    this.composer.addPass(fxPass);

    this.composer.addPass(new OutputPass());
  }

  // ---------- IPostFX ----------

  render(dt: number): void {
    this.time += dt;
    if (this.pulseValue > 0.001) {
      this.pulseValue *= Math.exp(-PULSE_DECAY * dt);
    } else {
      this.pulseValue = 0;
    }
    if (!this.enabled) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.uniforms.uPulse.value = this.pulseValue;
    this.uniforms.uTime.value = this.time;
    this.composer.render(dt);
  }

  resize(width: number, height: number): void {
    const pr = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(width, height);
    this.uniforms.uAspect.value = width / Math.max(1, height);
  }

  pulse(strength: number): void {
    this.pulseValue = Math.min(1.5, Math.max(this.pulseValue, strength));
  }

  // ---------- Extras ----------

  /** Postprocessing ein-/ausschalten (aus → direktes renderer.render für schwache Geräte). */
  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Bloom-Intensität nachjustieren (Standard 0.35). */
  setBloomStrength(strength: number): void {
    this.bloom.strength = strength;
  }

  dispose(): void {
    this.composer.dispose();
  }
}

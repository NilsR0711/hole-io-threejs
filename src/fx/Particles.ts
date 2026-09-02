/**
 * Particles – ein einzelnes THREE.Points mit vorallokiertem Pool (Staubwolke beim Verschlucken).
 * Keine Allokationen pro Frame: alle Zustände liegen in Float32Arrays.
 */
import * as THREE from 'three';
import type { IParticles } from '../core/contracts';

const POOL_SIZE = 2000;
const GRAVITY = 14;
const DRAG = 2.2;

const VERTEX = /* glsl */ `
attribute float aSize;
attribute float aLife;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  // Weich ein- und ausblenden
  vAlpha = smoothstep(0.0, 0.12, aLife) * smoothstep(0.0, 0.6, aLife);
  if (aLife <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // außerhalb des Clip-Raums
    gl_PointSize = 0.0;
    return;
  }
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio * (260.0 / max(1.0, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d = length(p);
  float a = smoothstep(0.5, 0.12, d) * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor * a, a);
}`;

export class Particles implements IParticles {
  readonly object: THREE.Points;

  private readonly positions = new Float32Array(POOL_SIZE * 3);
  private readonly colors = new Float32Array(POOL_SIZE * 3);
  private readonly sizes = new Float32Array(POOL_SIZE);
  private readonly lives = new Float32Array(POOL_SIZE);
  // CPU-only
  private readonly velocities = new Float32Array(POOL_SIZE * 3);
  private readonly maxLives = new Float32Array(POOL_SIZE);
  private readonly baseSizes = new Float32Array(POOL_SIZE);

  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly sizeAttr: THREE.BufferAttribute;
  private readonly lifeAttr: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;

  private cursor = 0;
  private aliveCount = 0;

  constructor() {
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    this.lifeAttr = new THREE.BufferAttribute(this.lives, 1);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.lifeAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aColor', this.colAttr);
    geo.setAttribute('aSize', this.sizeAttr);
    geo.setAttribute('aLife', this.lifeAttr);
    // Tote Partikel weit weg parken
    for (let i = 0; i < POOL_SIZE; i++) this.positions[i * 3 + 1] = -9999;

    this.material = new THREE.ShaderMaterial({
      uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) } },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    this.object = new THREE.Points(geo, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = 10;
    this.object.name = 'Particles';
  }

  // ---------- IParticles ----------

  burst(position: THREE.Vector3, color: THREE.Color, count: number, radius: number): void {
    const n = Math.min(count, POOL_SIZE);
    const r = color.r;
    const g = color.g;
    const b = color.b;
    const scale = Math.sqrt(Math.max(0.3, radius));
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % POOL_SIZE;
      if (this.lives[i] <= 0) this.aliveCount++;

      const ang = Math.random() * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ring = radius * (0.85 + Math.random() * 0.3);
      const i3 = i * 3;
      this.positions[i3] = position.x + ca * ring;
      this.positions[i3 + 1] = position.y + 0.15 + Math.random() * 0.3;
      this.positions[i3 + 2] = position.z + sa * ring;

      const outward = (1.2 + Math.random() * 2.2) * scale;
      const up = (2.5 + Math.random() * 4.5) * scale;
      this.velocities[i3] = ca * outward;
      this.velocities[i3 + 1] = up;
      this.velocities[i3 + 2] = sa * outward;

      // Leichte Farbvariation, etwas Richtung Weiß für den Glitzer-Effekt
      const tint = 0.75 + Math.random() * 0.45;
      const white = Math.random() * 0.25;
      this.colors[i3] = Math.min(1, r * tint + white);
      this.colors[i3 + 1] = Math.min(1, g * tint + white);
      this.colors[i3 + 2] = Math.min(1, b * tint + white);

      const life = 0.45 + Math.random() * 0.55;
      this.lives[i] = life;
      this.maxLives[i] = life;
      const size = (0.28 + Math.random() * 0.4) * (0.7 + radius * 0.08);
      this.baseSizes[i] = size;
      this.sizes[i] = size;
    }
    this.colAttr.needsUpdate = true;
    this.posAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.lifeAttr.needsUpdate = true;
  }

  update(dt: number): void {
    if (this.aliveCount === 0 || dt <= 0) return;
    const drag = Math.max(0, 1 - DRAG * dt);
    const pos = this.positions;
    const vel = this.velocities;
    const lives = this.lives;
    let alive = 0;
    for (let i = 0; i < POOL_SIZE; i++) {
      let life = lives[i];
      if (life <= 0) continue;
      life -= dt;
      const i3 = i * 3;
      if (life <= 0) {
        lives[i] = 0;
        this.sizes[i] = 0;
        pos[i3 + 1] = -9999;
        continue;
      }
      alive++;
      lives[i] = life;
      vel[i3 + 1] -= GRAVITY * dt;
      vel[i3] *= drag;
      vel[i3 + 2] *= drag;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      // Boden nicht durchdringen: sanft auf dem Boden ausrollen
      if (pos[i3 + 1] < 0.05) {
        pos[i3 + 1] = 0.05;
        vel[i3 + 1] *= -0.25;
      }
      const t = life / this.maxLives[i];
      this.sizes[i] = this.baseSizes[i] * (0.35 + 0.65 * Math.sqrt(t));
    }
    this.aliveCount = alive;
    this.posAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.lifeAttr.needsUpdate = true;
  }

  // ---------- Extras ----------

  /** Anzahl aktuell lebender Partikel (Debug/Statistik). */
  get alive(): number {
    return this.aliveCount;
  }

  /** Pixel-Ratio nach Resize aktualisieren (beeinflusst Punktgröße). */
  setPixelRatio(pr: number): void {
    this.material.uniforms.uPixelRatio.value = Math.min(pr, 2);
  }

  /** Alle Partikel sofort verwerfen (z. B. bei Rundenneustart). */
  clear(): void {
    this.lives.fill(0);
    this.sizes.fill(0);
    for (let i = 0; i < POOL_SIZE; i++) this.positions[i * 3 + 1] = -9999;
    this.aliveCount = 0;
    this.posAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.lifeAttr.needsUpdate = true;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}

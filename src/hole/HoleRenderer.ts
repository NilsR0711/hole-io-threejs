/**
 * Visual representation of a hole.
 *
 * Structure (everything under `object`, which is set to state.position every frame):
 *   scaled (x/z scale = animated radius, geometry is unit-sized)
 *     ├─ wall        inner wall, open cylinder, BackSide, gradient → black + swirl
 *     ├─ cap         black floor plate
 *     ├─ shadowRing  soft dark ring outside the edge (grounds the hole)
 *     ├─ glowRing    wide, faint color ring (glow)
 *     └─ rim         thin, glowing color ring in state.color
 *   label            sprite with the name (not scaled, always visible)
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';
import type { IHoleVisual } from '../core/contracts';

/* ----------------------------------------------------------- Constants ---- */

const WALL_DEPTH = 8;
const WALL_SEGMENTS = 48;
const RING_SEGMENTS = 64;
/** Height of the flat rings – just above sidewalk level (≈0.15) so nothing z-fights */
const RING_Y = 0.18;
const SHADOW_Y = RING_Y - 0.012;
const GLOW_Y = RING_Y - 0.004;
/** Animation response of the radius interpolation (1/s) */
const RADIUS_RESPONSE = 8;

/* -------------------------------------------------------------- Shader ---- */

const WALL_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vPos;
void main() {
  vUv = uv;
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WALL_FRAGMENT = /* glsl */ `
uniform vec3 uLipColor;
uniform vec3 uInnerColor;
uniform float uTime;
varying vec2 vUv;
varying vec3 vPos;

void main() {
  // vUv.y: 1 = top (edge), 0 = bottom (floor)
  float t = vUv.y;

  // Edge: short bright lip, then into inner color, then into black
  float lip = smoothstep(0.90, 1.0, t);
  float mid = smoothstep(0.25, 0.85, t);
  vec3 col = mix(vec3(0.0), uInnerColor, mid);
  col = mix(col, uLipColor, lip * 0.85);

  // subtle, slowly rotating streaks (only visible in the upper area)
  float ang = atan(vPos.x, vPos.z);
  float swirl = sin(ang * 7.0 + vPos.y * 1.6 - uTime * 0.7) * 0.5 + 0.5;
  swirl *= sin(ang * 3.0 - vPos.y * 0.8 + uTime * 0.35) * 0.5 + 0.5;
  col += uLipColor * swirl * 0.16 * pow(t, 3.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

const RING_VERTEX = /* glsl */ `
varying float vR;
void main() {
  vR = length(position.xy);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SHADOW_FRAGMENT = /* glsl */ `
uniform float uInner;
uniform float uOuter;
uniform float uOpacity;
varying float vR;
void main() {
  float a = 1.0 - smoothstep(uInner, uOuter, vR);
  a = a * a * (3.0 - 2.0 * a);
  gl_FragColor = vec4(0.0, 0.0, 0.0, a * uOpacity);
}
`;

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uInner;
uniform float uOuter;
uniform float uOpacity;
varying float vR;
void main() {
  float a = 1.0 - smoothstep(uInner, uOuter, vR);
  a *= a;
  gl_FragColor = vec4(uColor, a * uOpacity);
}
`;

/* -------------------------------------------------------------- Label ---- */

function makeLabelCanvas(name: string, color: THREE.Color): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 60px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const text = name.length > 16 ? `${name.slice(0, 15)}…` : name;
  const cx = canvas.width / 2;
  const cy = canvas.height / 2 - 8;

  // Outline
  ctx.lineWidth = 12;
  ctx.strokeStyle = 'rgba(8, 10, 16, 0.9)';
  ctx.strokeText(text, cx, cy);
  // Fill
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, cx, cy);

  // Color bar in hole color
  const width = Math.min(ctx.measureText(text).width, canvas.width - 40);
  ctx.fillStyle = `#${color.getHexString()}`;
  ctx.shadowColor = `#${color.getHexString()}`;
  ctx.shadowBlur = 12;
  const barH = 8;
  const barY = cy + 40;
  ctx.beginPath();
  ctx.roundRect(cx - width / 2, barY, width, barH, barH / 2);
  ctx.fill();

  return canvas;
}

/* --------------------------------------------------------------- Class ---- */

export class HoleVisual implements IHoleVisual {
  readonly object: THREE.Group;

  private readonly scaled: THREE.Group;
  private readonly wallGeo: THREE.CylinderGeometry;
  private readonly wallMat: THREE.ShaderMaterial;
  private readonly capGeo: THREE.CircleGeometry;
  private readonly capMat: THREE.MeshBasicMaterial;
  private readonly rimGeo: THREE.RingGeometry;
  private readonly rimMat: THREE.MeshBasicMaterial;
  private readonly glowGeo: THREE.RingGeometry;
  private readonly glowMat: THREE.ShaderMaterial;
  private readonly shadowGeo: THREE.RingGeometry;
  private readonly shadowMat: THREE.ShaderMaterial;

  private readonly label: THREE.Sprite;
  private readonly labelMat: THREE.SpriteMaterial;
  private labelTex: THREE.CanvasTexture | null = null;
  private labelName = '';
  private readonly labelColor = new THREE.Color();

  private visRadius: number;
  private time = 0;

  /**
   * @param groundColor Ground colour of the current map (blended into the hole lip)
   * @param innerColor  Colour of the inner wall / depth
   */
  constructor(state: HoleState, groundColor: number = CONFIG.colors.ground, innerColor: number = CONFIG.colors.holeInner) {
    this.object = new THREE.Group();
    this.object.name = `Hole:${state.name}`;
    this.object.position.copy(state.position);
    this.visRadius = state.radius;

    this.scaled = new THREE.Group();
    this.scaled.scale.set(this.visRadius, 1, this.visRadius);
    this.object.add(this.scaled);

    // --- Inner wall
    this.wallGeo = new THREE.CylinderGeometry(1, 0.85, WALL_DEPTH, WALL_SEGMENTS, 1, true);
    const lip = new THREE.Color(groundColor).lerp(new THREE.Color(innerColor), 0.45);
    this.wallMat = new THREE.ShaderMaterial({
      vertexShader: WALL_VERTEX,
      fragmentShader: WALL_FRAGMENT,
      uniforms: {
        uLipColor: { value: lip },
        uInnerColor: { value: new THREE.Color(innerColor) },
        uTime: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: true,
      depthTest: true,
    });
    const wall = new THREE.Mesh(this.wallGeo, this.wallMat);
    wall.position.y = -WALL_DEPTH / 2;
    wall.frustumCulled = false;
    this.scaled.add(wall);

    // --- Floor plate
    this.capGeo = new THREE.CircleGeometry(0.86, WALL_SEGMENTS);
    this.capMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const cap = new THREE.Mesh(this.capGeo, this.capMat);
    cap.rotation.x = -Math.PI / 2;
    cap.position.y = -WALL_DEPTH + 0.01;
    cap.frustumCulled = false;
    this.scaled.add(cap);

    // --- Soft shadow ring outside
    this.shadowGeo = new THREE.RingGeometry(0.98, 1.35, RING_SEGMENTS, 1);
    this.shadowMat = new THREE.ShaderMaterial({
      vertexShader: RING_VERTEX,
      fragmentShader: SHADOW_FRAGMENT,
      uniforms: {
        uInner: { value: 1.0 },
        uOuter: { value: 1.35 },
        uOpacity: { value: 0.55 },
      },
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const shadow = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = SHADOW_Y;
    shadow.renderOrder = 1;
    shadow.frustumCulled = false;
    this.scaled.add(shadow);

    // --- Glow ring (wide, faint, additive)
    this.glowGeo = new THREE.RingGeometry(1.0, 1.26, RING_SEGMENTS, 1);
    this.glowMat = new THREE.ShaderMaterial({
      vertexShader: RING_VERTEX,
      fragmentShader: GLOW_FRAGMENT,
      uniforms: {
        uColor: { value: state.color.clone() },
        uInner: { value: 1.04 },
        uOuter: { value: 1.26 },
        uOpacity: { value: 0.22 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const glow = new THREE.Mesh(this.glowGeo, this.glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = GLOW_Y;
    glow.renderOrder = 2;
    glow.frustumCulled = false;
    this.scaled.add(glow);

    // --- Thin color ring (identity)
    this.rimGeo = new THREE.RingGeometry(1.0, 1.075, RING_SEGMENTS, 1);
    this.rimMat = new THREE.MeshBasicMaterial({
      color: state.color,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      toneMapped: false,
    });
    const rim = new THREE.Mesh(this.rimGeo, this.rimMat);
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = RING_Y;
    rim.renderOrder = 3;
    rim.frustumCulled = false;
    this.scaled.add(rim);

    // --- Name label (outside the scaled group)
    this.labelMat = new THREE.SpriteMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.label = new THREE.Sprite(this.labelMat);
    this.label.renderOrder = 10;
    this.label.frustumCulled = false;
    this.object.add(this.label);
    this.refreshLabel(state);
    this.placeLabel();
  }

  update(state: HoleState, dt: number): void {
    this.object.visible = state.alive;
    if (!state.alive) return;

    this.object.position.copy(state.position);

    // Animate the radius smoothly so growth visibly "breathes"
    const k = 1 - Math.exp(-RADIUS_RESPONSE * dt);
    this.visRadius += (state.radius - this.visRadius) * k;
    this.scaled.scale.set(this.visRadius, 1, this.visRadius);

    this.time += dt;
    this.wallMat.uniforms.uTime.value = this.time;

    // Rim pulse: subtle, slightly faster while the hole is growing
    const growing = Math.abs(state.radius - this.visRadius) > 0.01;
    const pulse = Math.sin(this.time * (growing ? 6 : 2.4)) * 0.5 + 0.5;
    this.rimMat.opacity = 0.72 + pulse * 0.26;
    this.glowMat.uniforms.uOpacity.value = 0.16 + pulse * 0.12;

    // Sync color (cheap; allows color changes at runtime)
    this.rimMat.color.copy(state.color);
    (this.glowMat.uniforms.uColor.value as THREE.Color).copy(state.color);

    if (state.name !== this.labelName || !this.labelColor.equals(state.color)) {
      this.refreshLabel(state);
    }
    this.placeLabel();
  }

  dispose(): void {
    this.wallGeo.dispose();
    this.wallMat.dispose();
    this.capGeo.dispose();
    this.capMat.dispose();
    this.rimGeo.dispose();
    this.rimMat.dispose();
    this.glowGeo.dispose();
    this.glowMat.dispose();
    this.shadowGeo.dispose();
    this.shadowMat.dispose();
    this.labelTex?.dispose();
    this.labelMat.dispose();
    this.object.removeFromParent();
  }

  /* -------------------------------------------------------- internal ---- */

  private refreshLabel(state: HoleState): void {
    this.labelName = state.name;
    this.labelColor.copy(state.color);
    this.labelTex?.dispose();
    const tex = new THREE.CanvasTexture(makeLabelCanvas(state.name, state.color));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this.labelTex = tex;
    this.labelMat.map = tex;
    this.labelMat.needsUpdate = true;
  }

  private placeLabel(): void {
    const r = this.visRadius;
    // Label grows slightly with the radius so it stays readable when zooming out
    const h = 1.1 + r * 0.22;
    this.label.scale.set(h * 4, h, 1);
    this.label.position.set(0, 1.5 + r * 0.3, -r * 0.15);
  }
}

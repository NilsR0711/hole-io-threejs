/**
 * Low-poly mesh factory for all swallowable objects.
 *
 * Principles:
 * - Each prop is assembled from primitives (box, cylinder, cone, sphere, capsule) that are
 *   merged into ONE geometry per variant (vertex colors + vertex emissive).
 *   All props share a single material → one draw call per prop (building: 2, tower: 3,
 *   because their facades carry a window texture).
 * - Merged geometries are cached module-wide (key = kind + variant) so that thousands of
 *   props occupy only a few GPU resources.
 * - Each prop has its origin at the BASE (y = 0 = ground). Rotations while falling
 *   therefore pivot around the foot point.
 * - Stylized look: flat shaded, soft pastel tones for buildings, bold car colors,
 *   warm emissive surfaces (lamps, windows, headlights).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PropKind } from '../core/types';
import { createBeachProp, isBeachKind } from './BeachProps';

/** Factory result. Extends the contract signature with halfExtents for tight placement checks. */
export interface PropBuild {
  mesh: THREE.Object3D;
  /** Bounding-circle radius in the XZ plane */
  radius: number;
  height: number;
  mass: number;
  /** Half extents of the footprint in local X/Z (before rotation) */
  halfExtents: { x: number; z: number };
}

/** Optional hints for buildings so the city can fit footprints to the grid. */
export interface PropHint {
  /** Edge length of the footprint (buildings/towers) */
  footprint?: number;
  /** Depth of the footprint (defaults to `footprint`; used by beach hotels) */
  depth?: number;
  /** Number of storeys */
  storeys?: number;
}

// ---------------------------------------------------------------------------
// Shared material: vertex colors + vertex emissive (attribute aEmissive)
// ---------------------------------------------------------------------------

/** One material for all merged props. Emissive comes per vertex from `aEmissive`. */
export const PROP_MATERIAL: THREE.MeshStandardMaterial = (() => {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.8,
    metalness: 0.05,
  });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aEmissive;\nvarying vec3 vEmissive;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEmissive = aEmissive;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEmissive;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vEmissive;');
  };
  m.customProgramCacheKey = () => 'prop-vertex-emissive';
  m.name = 'PropMaterial';
  return m;
})();

// ---------------------------------------------------------------------------
// Primitive cache
// ---------------------------------------------------------------------------

const geoCache = new Map<string, THREE.BufferGeometry>();

export function cachedGeo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geoCache.get(key);
  if (!g) {
    g = make();
    geoCache.set(key, g);
  }
  return g;
}

/** Box, base at y=0 */
export function boxGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  return cachedGeo(`box:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0));
}
/** Cylinder (upright), base at y=0 */
export function cylGeo(rTop: number, rBot: number, h: number, seg = 12): THREE.BufferGeometry {
  return cachedGeo(`cyl:${rTop}:${rBot}:${h}:${seg}`, () =>
    new THREE.CylinderGeometry(rTop, rBot, h, seg).translate(0, h / 2, 0),
  );
}
/** Cylinder with axis along X (wheels, lids), centered */
export function cylXGeo(r: number, len: number, seg = 12): THREE.BufferGeometry {
  return cachedGeo(`cylx:${r}:${len}:${seg}`, () => new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2));
}
/** Cone, base at y=0 */
export function coneGeo(r: number, h: number, seg = 8): THREE.BufferGeometry {
  return cachedGeo(`cone:${r}:${h}:${seg}`, () => new THREE.ConeGeometry(r, h, seg).translate(0, h / 2, 0));
}
/** Sphere, centered */
export function sphereGeo(r: number, seg = 10): THREE.BufferGeometry {
  return cachedGeo(`sph:${r}:${seg}`, () => new THREE.SphereGeometry(r, seg, Math.max(6, Math.floor(seg * 0.75))));
}
/** Capsule, centered */
export function capsuleGeo(r: number, len: number): THREE.BufferGeometry {
  return cachedGeo(`cap:${r}:${len}`, () => new THREE.CapsuleGeometry(r, len, 3, 8));
}

// ---------------------------------------------------------------------------
// Parts → merged geometry
// ---------------------------------------------------------------------------

export interface Part {
  geo: THREE.BufferGeometry;
  color: number;
  /** Emissive color (sRGB hex) */
  emissive?: number;
  /** Emissive intensity (default 1) */
  ei?: number;
  x?: number;
  y?: number;
  z?: number;
  rotY?: number;
  /** Optional tilt (Euler XYZ, radians) – only used by props that need leaning parts */
  rotX?: number;
  rotZ?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

const tmpColor = new THREE.Color();
const tmpMatrix = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const tmpEuler = new THREE.Euler();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Merges parts into one geometry with attributes color + aEmissive (cached by key). */
export function assemble(key: string, parts: readonly Part[]): THREE.BufferGeometry {
  return cachedGeo(`merged:${key}`, () => {
    const pieces: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = p.geo.clone();
      if (p.rotX || p.rotZ) tmpQuat.setFromEuler(tmpEuler.set(p.rotX ?? 0, p.rotY ?? 0, p.rotZ ?? 0, 'XYZ'));
      else tmpQuat.setFromAxisAngle(Y_AXIS, p.rotY ?? 0);
      tmpMatrix.compose(tmpPos.set(p.x ?? 0, p.y ?? 0, p.z ?? 0), tmpQuat, tmpScale.set(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1));
      g.applyMatrix4(tmpMatrix);
      const n = g.getAttribute('position').count;
      const col = new Float32Array(n * 3);
      const emi = new Float32Array(n * 3);
      tmpColor.setHex(p.color);
      const cr = tmpColor.r;
      const cg = tmpColor.g;
      const cb = tmpColor.b;
      const ei = p.ei ?? 1;
      tmpColor.setHex(p.emissive ?? 0x000000);
      const er = tmpColor.r * ei;
      const eg = tmpColor.g * ei;
      const eb = tmpColor.b * ei;
      for (let i = 0; i < n; i++) {
        col[i * 3] = cr;
        col[i * 3 + 1] = cg;
        col[i * 3 + 2] = cb;
        emi[i * 3] = er;
        emi[i * 3 + 1] = eg;
        emi[i * 3 + 2] = eb;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aEmissive', new THREE.BufferAttribute(emi, 3));
      pieces.push(g);
    }
    const merged = mergeGeometries(pieces, false);
    for (const g of pieces) g.dispose();
    if (!merged) throw new Error(`Props: geometry merge failed (${key})`);
    merged.computeBoundingSphere();
    return merged;
  });
}

/** Creates the finished mesh of a merged prop */
export function mergedMesh(key: string, parts: readonly Part[]): THREE.Mesh {
  const m = new THREE.Mesh(assemble(key, parts), PROP_MATERIAL);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// ---------------------------------------------------------------------------
// Facade textures (one map + one emissive map per palette, shared)
// ---------------------------------------------------------------------------

interface FacadePalette {
  wall: string;
  band: string;
  frame: string;
  winLit: string;
  winDark: string;
  glow: string;
  /** Fraction of lit windows */
  litRatio: number;
}

/** Pastel facades for regular buildings */
const BUILDING_PALETTES: FacadePalette[] = [
  { wall: '#f1d2bd', band: '#dcb9a3', frame: '#8a6a58', winLit: '#ffe3a6', winDark: '#26303f', glow: '#ffcf85', litRatio: 0.55 },
  { wall: '#cfe1f1', band: '#b6cbe0', frame: '#5c6f86', winLit: '#fff0c2', winDark: '#1f2a3a', glow: '#ffd898', litRatio: 0.5 },
  { wall: '#dde8c8', band: '#c4d2ab', frame: '#6d7a55', winLit: '#ffe6ad', winDark: '#242e3a', glow: '#ffd390', litRatio: 0.6 },
  { wall: '#f3e3a9', band: '#dccb8e', frame: '#8a7a45', winLit: '#fff3cc', winDark: '#28303c', glow: '#ffdca0', litRatio: 0.5 },
  { wall: '#e7d3ef', band: '#cdb7d8', frame: '#7a5f87', winLit: '#ffe9b8', winDark: '#252b3c', glow: '#ffd59a', litRatio: 0.55 },
  { wall: '#f6c9c9', band: '#dfacac', frame: '#8f5d5d', winLit: '#ffe6ae', winDark: '#2a2a3a', glow: '#ffcf8c', litRatio: 0.5 },
];

/** Darker glass facades for towers */
const TOWER_PALETTES: FacadePalette[] = [
  { wall: '#334062', band: '#283452', frame: '#1c2440', winLit: '#a9d6ff', winDark: '#1a2238', glow: '#8ec4ff', litRatio: 0.65 },
  { wall: '#3d3f5c', band: '#31334c', frame: '#22243a', winLit: '#ffd9a0', winDark: '#1c1e30', glow: '#ffc784', litRatio: 0.6 },
  { wall: '#2f4a4f', band: '#263c40', frame: '#1a2b2e', winLit: '#c8f0ff', winDark: '#152428', glow: '#9fe2ff', litRatio: 0.7 },
];

interface FacadeTextures {
  map: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

const facadeTexCache = new Map<string, FacadeTextures | null>();

/** Small, independent PRNG only for texture patterns (the palette determines the pattern, not the game) */
function patternRng(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Creates (or returns from cache) the facade textures of a palette: 4 windows × 4 storeys per tile. */
function getFacadeTextures(group: 'b' | 't', idx: number): FacadeTextures | null {
  const key = `${group}${idx}`;
  const hit = facadeTexCache.get(key);
  if (hit !== undefined) return hit;
  if (typeof document === 'undefined') {
    facadeTexCache.set(key, null);
    return null;
  }
  const p = (group === 'b' ? BUILDING_PALETTES : TOWER_PALETTES)[idx];
  const size = 256;
  const cell = size / 4;
  const mk = (): [HTMLCanvasElement, CanvasRenderingContext2D] | null => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    return ctx ? [c, ctx] : null;
  };
  const a = mk();
  const b = mk();
  if (!a || !b) {
    facadeTexCache.set(key, null);
    return null;
  }
  const [cMap, ctx] = a;
  const [cEm, ectx] = b;
  const rnd = patternRng(idx + (group === 't' ? 100 : 0));

  ctx.fillStyle = p.wall;
  ctx.fillRect(0, 0, size, size);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  const winW = 34;
  const winH = 38;
  for (let row = 0; row < 4; row++) {
    // Floor band (at the bottom of the cell – texture V points up, canvas Y points down)
    ctx.fillStyle = p.band;
    ctx.fillRect(0, row * cell + cell - 4, size, 4);
    for (let col = 0; col < 4; col++) {
      const x = col * cell + (cell - winW) / 2;
      const y = row * cell + 10;
      const lit = rnd() < p.litRatio;
      ctx.fillStyle = p.frame;
      ctx.fillRect(x - 2, y - 2, winW + 4, winH + 4);
      ctx.fillStyle = lit ? p.winLit : p.winDark;
      ctx.fillRect(x, y, winW, winH);
      // Window cross
      ctx.fillStyle = p.frame;
      ctx.fillRect(x + winW / 2 - 1, y, 2, winH);
      ctx.fillRect(x, y + winH / 2 - 1, winW, 2);
      if (lit) {
        ectx.fillStyle = p.glow;
        ectx.globalAlpha = 0.75 + rnd() * 0.25;
        ectx.fillRect(x, y, winW, winH);
        ectx.globalAlpha = 1;
        ectx.fillStyle = '#000000';
        ectx.fillRect(x + winW / 2 - 1, y, 2, winH);
        ectx.fillRect(x, y + winH / 2 - 1, winW, 2);
      }
    }
  }

  const setup = (c: HTMLCanvasElement): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  };
  const tex: FacadeTextures = { map: setup(cMap), emissive: setup(cEm) };
  facadeTexCache.set(key, tex);
  return tex;
}

const facadeMatCache = new Map<string, THREE.MeshStandardMaterial[]>();

/**
 * Material set (6 faces) for a facade box: sides with window texture, roof/floor dark.
 * Shared per palette.
 */
function facadeMaterials(group: 'b' | 't', idx: number): THREE.MeshStandardMaterial[] {
  const key = `${group}${idx}`;
  let set = facadeMatCache.get(key);
  if (set) return set;
  const tex = getFacadeTextures(group, idx);
  let side: THREE.MeshStandardMaterial;
  if (tex) {
    side = new THREE.MeshStandardMaterial({
      map: tex.map,
      emissiveMap: tex.emissive,
      emissive: 0xffffff,
      emissiveIntensity: 1.1,
      roughness: 0.9,
      metalness: 0,
    });
  } else {
    const p = (group === 'b' ? BUILDING_PALETTES : TOWER_PALETTES)[idx];
    side = new THREE.MeshStandardMaterial({ color: new THREE.Color(p.wall), roughness: 0.9, flatShading: true });
  }
  const roof = new THREE.MeshStandardMaterial({ color: group === 'b' ? 0x3a3f52 : 0x262b3a, roughness: 0.95, flatShading: true });
  set = [side, side, roof, roof, side, side];
  facadeMatCache.set(key, set);
  return set;
}

/**
 * Building box with UVs that yield exactly `storeys` window rows on the side faces
 * and one window per ~2.5 units of width. Base at y=0.
 * Material groups: 0 +x, 1 -x, 2 +y (roof), 3 -y, 4 +z, 5 -z.
 */
export function facadeGeo(w: number, h: number, d: number, storeys: number): THREE.BufferGeometry {
  return cachedGeo(`facade:${w}:${h}:${d}:${storeys}`, () => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    const vRep = storeys / 4;
    for (let i = 0; i < uv.count; i++) {
      const face = Math.floor(i / 4);
      if (face === 2 || face === 3) continue;
      const width = face < 2 ? d : w;
      const uRep = Math.max(1, Math.round(width / 2.5)) / 4;
      uv.setXY(i, uv.getX(i) * uRep, uv.getY(i) * vRep);
    }
    uv.needsUpdate = true;
    return g;
  });
}

function facadeMesh(w: number, h: number, d: number, storeys: number, group: 'b' | 't', pal: number, y = 0): THREE.Mesh {
  const m = new THREE.Mesh(facadeGeo(w, h, d, storeys), facadeMaterials(group, pal));
  m.position.y = y;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// ---------------------------------------------------------------------------
// Color palettes
// ---------------------------------------------------------------------------

const CAR_COLORS = [0xff5252, 0x448aff, 0xffd740, 0x69f0ae, 0xff9100, 0xe040fb, 0xf5f5f5, 0x2d2d3a, 0x26c6da, 0xff4081];
const TRUCK_CAB_COLORS = [0xff7043, 0x42a5f5, 0xffca28, 0x66bb6a, 0xec407a];
const TRUCK_CARGO_COLORS = [0xf2f2f2, 0xd9dde5, 0xffe0b2, 0xc8e6c9];
const BUS_COLORS = [0xffc93c, 0x3d8bff, 0xff5e5e, 0x4dd0a5];
const HOUSE_WALLS = [0xf7e1c6, 0xd6e6f5, 0xe6f0d2, 0xfbe9b0, 0xecd9f2, 0xf9d3d3, 0xfff1e0];
const HOUSE_ROOFS = [0x5a4a5f, 0x4a4f63, 0x6b4a3a, 0x3f5560, 0x7a3e4a];
const TREE_GREENS = [0x4caf50, 0x66bb6a, 0x7cb342, 0x43a047, 0x8bc34a];
const TREE_AUTUMN = [0xff8f3f, 0xe94f5a, 0xf5b942];
const BUSH_GREENS = [0x5cb860, 0x7bc06a, 0x4e9f52, 0x9ccc65];
const SHIRT_COLORS = [0xff6b6b, 0x4dabf7, 0xffd43b, 0x69db7c, 0xda77f2, 0xff922b, 0xf8f9fa, 0x20c997];
const PANTS_COLORS = [0x2f3542, 0x3d5a80, 0x57606f, 0x6c4f3d];
const SKIN_COLORS = [0xf5cba7, 0xe0ac69, 0xc68642, 0x8d5524, 0xffe0bd];

const DARK_METAL = 0x2a2d38;
const WOOD = 0x9c6b3c;
const TRUNK = 0x6d4c33;
const WHEEL = 0x1a1a1f;
const GLASS = 0x1c2333;
const HEADLIGHT = 0xfff3c0;
const TAILLIGHT = 0xff3b3b;
const ROOF_GREY = 0x4a5066;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function pickIdx(len: number, rng: () => number): number {
  return Math.min(len - 1, Math.floor(rng() * len));
}
export function irange(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}
export function build(mesh: THREE.Object3D, hx: number, hz: number, height: number, mass: number): PropBuild {
  return { mesh, radius: Math.hypot(hx, hz), height, mass, halfExtents: { x: hx, z: hz } };
}
/** Slightly scales a finished prop (organic objects) – radius/height/mass follow along. */
export function jitterScale(b: PropBuild, rng: () => number, min = 0.9, max = 1.15): PropBuild {
  const s = min + rng() * (max - min);
  b.mesh.scale.setScalar(s);
  b.mesh.rotation.y = rng() * Math.PI * 2;
  b.radius *= s;
  b.height *= s;
  b.mass *= s * s;
  b.halfExtents.x *= s;
  b.halfExtents.z *= s;
  return b;
}

// ---------------------------------------------------------------------------
// Individual prop kinds
// ---------------------------------------------------------------------------

function makeLamp(): PropBuild {
  const parts: Part[] = [
    { geo: cylGeo(0.14, 0.2, 0.25, 8), color: DARK_METAL },
    { geo: cylGeo(0.06, 0.09, 4.0, 8), color: DARK_METAL, y: 0.25 },
    // Lamp head: glowing core + dark cap
    { geo: boxGeo(0.46, 0.34, 0.46), color: 0xffe9c0, emissive: 0xffc670, ei: 2.6, y: 4.2 },
    { geo: boxGeo(0.56, 0.1, 0.56), color: DARK_METAL, y: 4.54 },
    { geo: coneGeo(0.36, 0.22, 4), color: DARK_METAL, y: 4.64 },
  ];
  return build(mergedMesh('lamp', parts), 0.3, 0.3, 4.9, 2);
}

function makeHydrant(): PropBuild {
  const red = 0xe53935;
  const parts: Part[] = [
    { geo: cylGeo(0.2, 0.22, 0.12, 8), color: 0xb71c1c },
    { geo: cylGeo(0.15, 0.17, 0.66, 8), color: red, y: 0.12 },
    { geo: sphereGeo(0.17, 8), color: red, y: 0.8 },
    { geo: cylXGeo(0.07, 0.5, 6), color: red, y: 0.5 },
    { geo: cylGeo(0.06, 0.06, 0.12, 6), color: 0xffd54f, y: 0.92 },
  ];
  return build(mergedMesh('hydrant', parts), 0.27, 0.27, 1.0, 1.5);
}

function makeBench(): PropBuild {
  const parts: Part[] = [
    { geo: boxGeo(0.08, 0.44, 0.5), color: DARK_METAL, x: -0.72 },
    { geo: boxGeo(0.08, 0.44, 0.5), color: DARK_METAL, x: 0.72 },
    { geo: boxGeo(1.7, 0.08, 0.5), color: WOOD, y: 0.44 },
    { geo: boxGeo(0.08, 0.5, 0.07), color: DARK_METAL, x: -0.72, y: 0.5, z: -0.22 },
    { geo: boxGeo(0.08, 0.5, 0.07), color: DARK_METAL, x: 0.72, y: 0.5, z: -0.22 },
    { geo: boxGeo(1.7, 0.4, 0.07), color: WOOD, y: 0.6, z: -0.25 },
  ];
  return build(mergedMesh('bench', parts), 0.85, 0.3, 1.0, 3);
}

function makeTrash(): PropBuild {
  const parts: Part[] = [
    { geo: cylGeo(0.27, 0.24, 0.85, 10), color: 0x2f6f4e },
    { geo: cylGeo(0.3, 0.28, 0.07, 10), color: 0x1f4a35, y: 0.85 },
    { geo: cylGeo(0.12, 0.12, 0.05, 8), color: 0x152e22, y: 0.92 },
  ];
  return build(mergedMesh('trash', parts), 0.3, 0.3, 0.97, 1);
}

function makeMailbox(): PropBuild {
  const blue = 0x2f6bd6;
  const parts: Part[] = [
    { geo: boxGeo(0.14, 0.5, 0.14), color: DARK_METAL },
    { geo: boxGeo(0.56, 0.55, 0.42), color: blue, y: 0.5 },
    { geo: cylXGeo(0.21, 0.56, 10), color: blue, y: 1.05 },
    { geo: boxGeo(0.3, 0.05, 0.1), color: 0xffffff, emissive: 0xffffff, ei: 0.15, y: 0.75, z: 0.22 },
  ];
  return build(mergedMesh('mailbox', parts), 0.3, 0.3, 1.26, 2);
}

function makeHuman(rng: () => number): PropBuild {
  const si = pickIdx(SHIRT_COLORS.length, rng);
  const ki = pickIdx(SKIN_COLORS.length, rng);
  const shirt = SHIRT_COLORS[si];
  const pants = PANTS_COLORS[si % PANTS_COLORS.length];
  const skin = SKIN_COLORS[ki];
  const parts: Part[] = [
    { geo: boxGeo(0.13, 0.72, 0.2), color: pants, x: -0.085 },
    { geo: boxGeo(0.13, 0.72, 0.2), color: pants, x: 0.085 },
    { geo: capsuleGeo(0.19, 0.4), color: shirt, y: 1.1 },
    { geo: capsuleGeo(0.06, 0.4), color: shirt, x: -0.26, y: 1.08 },
    { geo: capsuleGeo(0.06, 0.4), color: shirt, x: 0.26, y: 1.08 },
    { geo: sphereGeo(0.15, 8), color: skin, y: 1.62 },
  ];
  return jitterScale(build(mergedMesh(`human:${si}:${ki}`, parts), 0.3, 0.3, 1.8, 1), rng, 0.9, 1.08);
}

function makeBush(rng: () => number): PropBuild {
  const ci = pickIdx(BUSH_GREENS.length, rng);
  const c1 = BUSH_GREENS[ci];
  const c2 = BUSH_GREENS[(ci + 1) % BUSH_GREENS.length];
  const parts: Part[] = [
    { geo: sphereGeo(0.55, 8), color: c1, y: 0.42, sy: 0.8 },
    { geo: sphereGeo(0.38, 7), color: c2, x: 0.4, y: 0.32, z: 0.15 },
    { geo: sphereGeo(0.32, 7), color: c1, x: -0.35, y: 0.3, z: -0.2 },
  ];
  return jitterScale(build(mergedMesh(`bush:${ci}`, parts), 0.75, 0.7, 0.9, 2), rng);
}

function makeTree(rng: () => number): PropBuild {
  const variant = irange(rng, 0, 2);
  const autumn = rng() < 0.18;
  const palette = autumn ? TREE_AUTUMN : TREE_GREENS;
  const li = pickIdx(palette.length, rng);
  const leaf = palette[li];
  const leaf2 = palette[(li + 1) % palette.length];
  const parts: Part[] = [];
  let r = 1.2;
  let h = 4.3;
  if (variant === 0) {
    // Conifer: three stacked cones
    parts.push({ geo: cylGeo(0.12, 0.2, 1.2, 7), color: TRUNK });
    parts.push({ geo: coneGeo(1.3, 1.6, 7), color: leaf, y: 1.0 });
    parts.push({ geo: coneGeo(1.0, 1.4, 7), color: leaf2, y: 2.1 });
    parts.push({ geo: coneGeo(0.65, 1.2, 7), color: leaf, y: 3.1 });
    r = 1.3;
    h = 4.3;
  } else if (variant === 1) {
    // Deciduous tree: two spheres
    parts.push({ geo: cylGeo(0.14, 0.22, 1.5, 7), color: TRUNK });
    parts.push({ geo: sphereGeo(1.15, 8), color: leaf, y: 2.35 });
    parts.push({ geo: sphereGeo(0.8, 7), color: leaf2, x: 0.35, y: 3.2, z: 0.1 });
    r = 1.2;
    h = 4.0;
  } else {
    // Wide tiers
    parts.push({ geo: cylGeo(0.13, 0.2, 1.0, 7), color: TRUNK });
    parts.push({ geo: coneGeo(1.45, 1.1, 6), color: leaf2, y: 0.9 });
    parts.push({ geo: coneGeo(1.1, 1.0, 6), color: leaf, y: 1.7 });
    parts.push({ geo: coneGeo(0.75, 0.9, 6), color: leaf2, y: 2.5 });
    r = 1.45;
    h = 3.4;
  }
  return jitterScale(build(mergedMesh(`tree:${variant}:${autumn ? 'a' : 'g'}${li}`, parts), r, r, h, 6), rng);
}

function pushWheels(parts: Part[], r: number, w: number, xs: number, zs: readonly number[]): void {
  const geo = cylXGeo(r, w, 10);
  for (const z of zs) {
    parts.push({ geo, color: WHEEL, x: -xs, y: r, z });
    parts.push({ geo, color: WHEEL, x: xs, y: r, z });
  }
}

function pushLights(parts: Part[], halfW: number, y: number, zFront: number, zBack: number, size = 0.3): void {
  const headGeo = boxGeo(size, size * 0.5, 0.08);
  const tailGeo = boxGeo(size, size * 0.4, 0.08);
  parts.push({ geo: headGeo, color: HEADLIGHT, emissive: 0xfff0c0, ei: 3, x: -halfW + size * 0.7, y, z: zFront });
  parts.push({ geo: headGeo, color: HEADLIGHT, emissive: 0xfff0c0, ei: 3, x: halfW - size * 0.7, y, z: zFront });
  parts.push({ geo: tailGeo, color: TAILLIGHT, emissive: 0xff2020, ei: 2, x: -halfW + size * 0.7, y, z: zBack });
  parts.push({ geo: tailGeo, color: TAILLIGHT, emissive: 0xff2020, ei: 2, x: halfW - size * 0.7, y, z: zBack });
}

function makeCar(rng: () => number): PropBuild {
  const ci = pickIdx(CAR_COLORS.length, rng);
  const paint = CAR_COLORS[ci];
  const parts: Part[] = [
    { geo: boxGeo(1.8, 0.55, 4.0), color: paint, y: 0.34 },
    { geo: boxGeo(1.62, 0.36, 2.0), color: GLASS, y: 0.89, z: -0.2 },
    { geo: boxGeo(1.55, 0.14, 1.85), color: paint, y: 1.25, z: -0.2 },
  ];
  pushWheels(parts, 0.34, 0.26, 0.86, [1.25, -1.25]);
  pushLights(parts, 0.9, 0.62, 2.0, -2.0);
  return build(mergedMesh(`car:${ci}`, parts), 0.9, 2.0, 1.4, 25);
}

function makeTruck(rng: () => number): PropBuild {
  const ci = pickIdx(TRUCK_CAB_COLORS.length, rng);
  const gi = pickIdx(TRUCK_CARGO_COLORS.length, rng);
  const cab = TRUCK_CAB_COLORS[ci];
  const cargo = TRUCK_CARGO_COLORS[gi];
  const parts: Part[] = [
    { geo: boxGeo(2.0, 0.4, 7.2), color: 0x23262f, y: 0.5 },
    { geo: boxGeo(2.3, 1.7, 2.0), color: cab, y: 0.9, z: 2.5 },
    { geo: boxGeo(2.32, 0.6, 1.2), color: GLASS, y: 1.9, z: 2.75 },
    { geo: boxGeo(2.2, 0.3, 1.9), color: cab, y: 2.5, z: 2.5 },
    { geo: boxGeo(2.4, 2.6, 4.7), color: cargo, y: 0.7, z: -1.1 },
  ];
  pushWheels(parts, 0.5, 0.35, 1.05, [2.4, -0.6, -2.4]);
  pushLights(parts, 1.15, 0.85, 3.5, -3.5, 0.32);
  return build(mergedMesh(`truck:${ci}:${gi}`, parts), 1.2, 3.6, 3.3, 60);
}

function makeBus(rng: () => number): PropBuild {
  const ci = pickIdx(BUS_COLORS.length, rng);
  const paint = BUS_COLORS[ci];
  const parts: Part[] = [
    { geo: boxGeo(2.5, 2.6, 11), color: paint, y: 0.5 },
    { geo: boxGeo(2.56, 0.8, 10.2), color: 0xbfe3ff, emissive: 0x9fd0ff, ei: 0.7, y: 1.85 },
    { geo: boxGeo(2.4, 0.15, 10.8), color: 0xe6e6ea, y: 3.1 },
    { geo: boxGeo(0.9, 1.3, 0.06), color: GLASS, x: 0.75, y: 0.6, z: 5.5 },
  ];
  pushWheels(parts, 0.5, 0.35, 1.15, [3.6, -3.6]);
  pushLights(parts, 1.25, 0.9, 5.5, -5.5, 0.36);
  return build(mergedMesh(`bus:${ci}`, parts), 1.25, 5.5, 3.25, 90);
}

function makeHouse(rng: () => number): PropBuild {
  const wi = pickIdx(HOUSE_WALLS.length, rng);
  const ri = pickIdx(HOUSE_ROOFS.length, rng);
  const wall = HOUSE_WALLS[wi];
  const roof = HOUSE_ROOFS[ri];
  const W = 6;
  const H = 3.2;
  const winGeoZ = boxGeo(0.9, 0.9, 0.1);
  const winGeoX = boxGeo(0.1, 0.9, 0.9);
  const win = { color: 0x8a6a3a, emissive: 0xffd28a, ei: 1.4 };
  const parts: Part[] = [
    { geo: boxGeo(W, H, W), color: wall },
    // Hip roof: 4-sided cone, rotated 45°, with overhang
    { geo: coneGeo(4.7, 2.3, 4), color: roof, y: H, rotY: Math.PI / 4 },
    { geo: boxGeo(0.6, 1.4, 0.6), color: 0x8a7a75, x: 1.6, y: H + 0.6, z: -1.4 },
    // Door + windows (front = +z)
    { geo: boxGeo(0.9, 1.9, 0.1), color: 0x5a3a2a, emissive: 0xff9f5a, ei: 0.6, z: W / 2 + 0.02 },
    { geo: winGeoZ, ...win, x: -1.8, y: 1.5, z: W / 2 + 0.02 },
    { geo: winGeoZ, ...win, x: 1.8, y: 1.5, z: W / 2 + 0.02 },
    { geo: winGeoX, ...win, x: W / 2 + 0.02, y: 1.5, z: -1.5 },
    { geo: winGeoX, ...win, x: W / 2 + 0.02, y: 1.5, z: 1.5 },
    { geo: winGeoX, ...win, x: -W / 2 - 0.02, y: 1.5 },
    { geo: winGeoZ, ...win, y: 1.5, z: -W / 2 - 0.02 },
  ];
  return build(mergedMesh(`house:${wi}:${ri}`, parts), 3.35, 3.35, H + 2.3, 250);
}

function makeBuilding(rng: () => number, hint: PropHint): PropBuild {
  const g = new THREE.Group();
  const w = hint.footprint ?? [6, 8, 8, 10][pickIdx(4, rng)];
  const d = hint.footprint ?? [6, 8, 8, 10][pickIdx(4, rng)];
  const storeys = hint.storeys ?? irange(rng, 2, 5);
  const SH = 3.0;
  const H = storeys * SH;
  const pal = irange(rng, 0, BUILDING_PALETTES.length - 1);
  g.add(facadeMesh(w, H, d, storeys, 'b', pal));
  // Rooftop structures + entrance (front = +z) – merged
  const parts: Part[] = [
    { geo: boxGeo(w * 0.35, 0.8, d * 0.35), color: ROOF_GREY, x: -w * 0.15, y: H, z: d * 0.1 },
    { geo: boxGeo(1.0, 0.7, 1.0), color: 0x9aa0b0, x: w * 0.25, y: H, z: -d * 0.25 },
    { geo: boxGeo(1.8, 2.5, 0.15), color: 0x4a3a30, emissive: 0xffc98a, ei: 1.4, z: d / 2 + 0.02 },
    { geo: boxGeo(2.6, 0.2, 1.2), color: ROOF_GREY, y: 2.6, z: d / 2 + 0.5 },
  ];
  g.add(mergedMesh(`bdetail:${w}:${d}:${storeys}`, parts));
  return build(g, w / 2, d / 2, H + 0.8, 900);
}

function makeTower(rng: () => number, hint: PropHint): PropBuild {
  const g = new THREE.Group();
  const w = hint.footprint ?? [8, 10][pickIdx(2, rng)];
  const storeys = hint.storeys ?? irange(rng, 8, 14);
  const SH = 3.0;
  const H = storeys * SH;
  const pal = irange(rng, 0, TOWER_PALETTES.length - 1);
  g.add(facadeMesh(w, H, w, storeys, 't', pal));
  // Tapered top section (2 storeys)
  const w2 = Math.round(w * 0.6 * 10) / 10;
  g.add(facadeMesh(w2, SH * 2, w2, 2, 't', pal, H));
  // Cap + antenna + entrance – merged
  const top = H + SH * 2;
  const parts: Part[] = [
    { geo: boxGeo(w * 0.3, 1.2, w * 0.3), color: 0x262b3a, y: top },
    { geo: cylGeo(0.06, 0.1, 3.5, 6), color: 0x9aa0b0, y: top + 1.2 },
    { geo: sphereGeo(0.2, 6), color: 0xff3040, emissive: 0xff2030, ei: 4, y: top + 4.8 },
    { geo: boxGeo(3.0, 3.0, 0.15), color: 0x2a3040, emissive: 0x9fd0ff, ei: 1.2, z: w / 2 + 0.02 },
  ];
  g.add(mergedMesh(`tdetail:${w}:${storeys}`, parts));
  return build(g, w / 2, w / 2, top + 5, 3000);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Creates a prop of the given kind. `rng` yields numbers in [0,1) and determines
 * color variant, shape variant and slight size variation.
 * The mesh origin is at the base (y=0 = ground).
 */
export function createProp(kind: PropKind, rng: () => number, hint: PropHint = {}): PropBuild {
  if (isBeachKind(kind)) return createBeachProp(kind, rng, hint);
  switch (kind) {
    case 'lamp':
      return makeLamp();
    case 'hydrant':
      return makeHydrant();
    case 'bench':
      return makeBench();
    case 'trash':
      return makeTrash();
    case 'mailbox':
      return makeMailbox();
    case 'human':
      return makeHuman(rng);
    case 'bush':
      return makeBush(rng);
    case 'tree':
      return makeTree(rng);
    case 'car':
      return makeCar(rng);
    case 'truck':
      return makeTruck(rng);
    case 'bus':
      return makeBus(rng);
    case 'house':
      return makeHouse(rng);
    case 'building':
      return makeBuilding(rng, hint);
    case 'tower':
      return makeTower(rng, hint);
    default:
      throw new Error(`Props: unknown prop kind "${kind as string}"`);
  }
}

/** Number of cached geometries/materials (debug/stats) */
export function propCacheStats(): { geometries: number; materials: number; textures: number } {
  let textures = 0;
  facadeTexCache.forEach((t) => {
    if (t) textures += 2;
  });
  // PROP_MATERIAL + one side and one roof material per palette
  return { geometries: geoCache.size, materials: 1 + facadeMatCache.size * 2, textures };
}

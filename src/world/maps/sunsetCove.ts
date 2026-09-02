/**
 * Sunset Cove – a tropical beach resort at golden hour.
 *
 * Wooden boardwalk grid instead of roads, sand instead of asphalt. The wide belt
 * outside the outermost boardwalks is the beach on the east side (loungers,
 * umbrellas, sandcastles, lifeguard towers, boats and jet skis pulled up on the
 * sand, a lighthouse in the north-east corner, a pier reaching into an animated
 * ocean outside the playable area) and palm dunes on the other three sides.
 * The block column next to the beach is the promenade (bars, ice cream stands);
 * inland blocks hold pastel hotels, thatched bungalows, palm groves and buggy parking.
 */
import * as THREE from 'three';
import type { PropKind } from '../../core/types';
import { createProp } from '../Props';
import type { CityBuilder, MapTheme, ThemeExtras } from './MapTheme';

type BlockType = 'plaza' | 'promenade' | 'resort' | 'bungalows' | 'palmgrove' | 'parking';

const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const yAxis = new THREE.Vector3(0, 1, 0);

const PLANK_COLOR = 0xc08a55;
/** Length of one plank tile (8 planks × 0.3 m) */
const PLANK_TILE = 2.4;
/** Pier centre line (z) and where its deck starts on the sand (x) */
const PIER_Z = 0;
const PIER_START = 91;
const PIER_LENGTH = 54;
const PIER_WIDTH = 5;

// ---------------------------------------------------------------------------
// Boardwalk material (shared canvas texture)
// ---------------------------------------------------------------------------

let plankTexture: THREE.CanvasTexture | null | undefined;
let plankMaterial: THREE.MeshStandardMaterial | null = null;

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

/** 8 planks (across the walkway) × 2 boards (along it) with dark seams */
function getPlankTexture(): THREE.CanvasTexture | null {
  if (plankTexture !== undefined) return plankTexture;
  if (typeof document === 'undefined') {
    plankTexture = null;
    return null;
  }
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) {
    plankTexture = null;
    return null;
  }
  const rnd = patternRng(7);
  const tones = ['#c8925c', '#bb8650', '#d19a63', '#b07a46', '#c48c57', '#d4a26c'];
  ctx.fillStyle = '#4a3320';
  ctx.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 8; i++) {
    const y = i * 32;
    ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
    ctx.fillRect(0, y + 2, 62, 28);
    ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
    ctx.fillRect(66, y + 2, 62, 28);
    ctx.fillStyle = 'rgba(0,0,0,0.09)';
    for (let k = 0; k < 3; k++) ctx.fillRect(0, y + 4 + Math.floor(rnd() * 24), 128, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(0, y + 2, 128, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  plankTexture = t;
  return t;
}

function getPlankMaterial(): THREE.MeshStandardMaterial {
  if (plankMaterial) return plankMaterial;
  const tex = getPlankTexture();
  plankMaterial = new THREE.MeshStandardMaterial({
    map: tex,
    color: tex ? 0xffffff : PLANK_COLOR,
    roughness: 0.9,
    metalness: 0,
  });
  plankMaterial.name = 'BoardwalkMaterial';
  return plankMaterial;
}

/** Flat plank deck; `length` runs along Z (or X when `alongX`), planks repeat along it */
function boardwalkGeo(width: number, length: number, alongX: boolean): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, length).rotateX(-Math.PI / 2);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  const rep = length / PLANK_TILE;
  for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * rep);
  uv.needsUpdate = true;
  if (alongX) g.rotateY(Math.PI / 2);
  return g;
}

// ---------------------------------------------------------------------------
// Ocean (one mesh, one shader)
// ---------------------------------------------------------------------------

const OCEAN_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const OCEAN_FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform float uTime;
uniform float uShore;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uWet;
uniform vec3 uGlint;
varying vec3 vWorld;

float oHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
  float x = vWorld.x;
  float z = vWorld.z;
  float t = uTime;

  // Shoreline that breathes back and forth
  float shore = uShore + 0.9 * sin(t * 0.9 + z * 0.08) + 0.5 * sin(t * 0.55 - z * 0.21 + 1.3);
  float d = x - shore;

  // Two rolling sine wave systems heading for the shore
  float w1 = sin(x * 0.22 + z * 0.03 - t * 1.6);
  float w2 = sin(x * 0.09 - z * 0.02 - t * 0.9 + 1.7);
  float w3 = sin(z * 0.31 + x * 0.06 + t * 0.7);
  float wave = 0.5 + 0.3 * w1 + 0.12 * w2 + 0.08 * w3;
  float depth = clamp(d / 45.0, 0.0, 1.0);

  vec3 col = mix(uShallow, uDeep, smoothstep(0.0, 1.0, depth * 0.9 + 0.1));
  col = mix(col, uShallow * 1.18, wave * 0.55 * (1.0 - depth * 0.7));
  col = mix(col, uDeep * 0.85, smoothstep(0.55, 1.0, -w1) * 0.35 * (1.0 - depth * 0.5));

  // Foam on the crests and along the shoreline
  float crest = smoothstep(0.86, 0.99, w1) * (1.0 - depth * 0.85);
  col = mix(col, uFoam, crest * 0.55);
  float foam = smoothstep(2.6, 0.0, abs(d - 0.7)) * (0.55 + 0.45 * sin(z * 0.9 + t * 2.0 + x * 1.3));
  foam += smoothstep(1.2, 0.0, abs(d - 4.5 - 1.2 * sin(t * 1.1 + z * 0.13))) * 0.5;
  col = mix(col, uFoam, clamp(foam, 0.0, 1.0) * 0.9);

  // Sun glints
  vec2 cell = floor(vec2(x, z) * 4.5 + vec2(floor(t * 6.0) * 0.37, 0.0));
  float glint = step(0.9965, oHash(cell)) * (0.4 + 0.6 * w1) * (1.0 - depth * 0.6) * step(0.0, d);
  col += uGlint * glint * 0.45;

  // Wet sand in front of the water line, then water
  float wet = smoothstep(-7.0, -0.4, d) * 0.3;
  float water = smoothstep(-0.5, 1.4, d);
  vec3 outCol = mix(uWet, col, water);
  float alpha = mix(wet, 0.88, water);
  gl_FragColor = vec4(outCol, alpha);
  #include <fog_fragment>
}`;

interface OceanUniforms {
  uTime: THREE.IUniform<number>;
  uShore: THREE.IUniform<number>;
  uDeep: THREE.IUniform<THREE.Color>;
  uShallow: THREE.IUniform<THREE.Color>;
  uFoam: THREE.IUniform<THREE.Color>;
  uWet: THREE.IUniform<THREE.Color>;
  uGlint: THREE.IUniform<THREE.Color>;
}

let oceanMaterial: THREE.ShaderMaterial | null = null;
let oceanUniforms: OceanUniforms | null = null;
let oceanGeometry: THREE.PlaneGeometry | null = null;

function getOcean(shoreX: number): { material: THREE.ShaderMaterial; uniforms: OceanUniforms; geometry: THREE.PlaneGeometry } {
  if (!oceanMaterial || !oceanUniforms || !oceanGeometry) {
    const own: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uShore: { value: shoreX },
      uDeep: { value: new THREE.Color(0x0f5e9c) },
      uShallow: { value: new THREE.Color(0x35c3d8) },
      uFoam: { value: new THREE.Color(0xf4fbff) },
      uWet: { value: new THREE.Color(0x6e5236) },
      uGlint: { value: new THREE.Color(0xffe2b0).multiplyScalar(1.4) },
    };
    oceanMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, own]),
      vertexShader: OCEAN_VERTEX,
      fragmentShader: OCEAN_FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    // merge() clones – keep references to the live uniform objects
    oceanUniforms = oceanMaterial.uniforms as unknown as OceanUniforms;
    oceanMaterial.name = 'OceanMaterial';
    oceanGeometry = new THREE.PlaneGeometry(180, 320).rotateX(-Math.PI / 2);
  }
  oceanUniforms.uShore.value = shoreX;
  return { material: oceanMaterial, uniforms: oceanUniforms, geometry: oceanGeometry };
}

// ---------------------------------------------------------------------------
// Boardwalks, plaza, horizon
// ---------------------------------------------------------------------------

/** East edge of the promenade boardwalk – the beach starts here */
function beachEdge(city: CityBuilder): number {
  return city.roadCoords[city.roadCoords.length - 1] + city.layout.road / 2;
}

function buildRoads(city: CityBuilder): void {
  const { road: ROAD, block: BLOCK, sidewalk: SIDEWALK, plazaClear: PLAZA_CLEAR } = city.layout;
  const half = city.half;
  const mat = getPlankMaterial();
  const edge = beachEdge(city);
  const mainLen = edge + half;
  const pathLen = PIER_START - edge;

  for (const c of city.roadCoords) {
    const mz = new THREE.Mesh(boardwalkGeo(ROAD, city.size, false), mat);
    mz.position.set(c, 0.02, 0);
    city.addOverlay(mz);
    // Boardwalks across the map stop at the promenade …
    const mx = new THREE.Mesh(boardwalkGeo(ROAD, mainLen, true), mat);
    mx.position.set(-half + mainLen / 2, 0.021, c);
    city.addOverlay(mx);
    // … and continue as narrow plank paths over the sand
    const path = new THREE.Mesh(boardwalkGeo(2.4, pathLen, true), mat);
    path.position.set(edge + pathLen / 2, 0.022, c);
    city.addOverlay(path);
  }

  // Central plaza: terracotta tiles, coral ring, light centre
  const plaza = new THREE.Mesh(
    new THREE.CircleGeometry(BLOCK / 2 - SIDEWALK, 48).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xd9906a, roughness: 0.9 }),
  );
  plaza.position.y = 0.03;
  city.addOverlay(plaza);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(PLAZA_CLEAR + 1.6, PLAZA_CLEAR + 1.9, 64).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x7a2f2a, emissive: 0xff6f61, emissiveIntensity: 0.35, roughness: 0.6 }),
  );
  ring.position.y = 0.04;
  city.addOverlay(ring);
  const centre = new THREE.Mesh(
    new THREE.CircleGeometry(2.6, 32).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xf3e3c8, roughness: 0.9 }),
  );
  centre.position.y = 0.035;
  city.addOverlay(centre);

  // Keep the sand under the pier free of props
  city.addBlocker(PIER_START + 4.5, PIER_Z, 6, PIER_WIDTH / 2 + 1.0);
}

/** Hazy hills on the landward horizon and a few islands out at sea */
function buildSkyline(city: CityBuilder): void {
  const rng = city.rng;
  const geo = new THREE.SphereGeometry(1, 10, 7);
  const count = 28;
  const hills = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x7fae7c, roughness: 1, flatShading: true }), count);
  for (let i = 0; i < count; i++) {
    const a = 0.9 + (i / count) * (Math.PI * 2 - 1.8) + (rng() - 0.5) * 0.08;
    const dist = city.half + 45 + rng() * 40;
    const w = 18 + rng() * 22;
    const h = 5 + rng() * 9;
    const d = 14 + rng() * 18;
    tmpQuat.setFromAxisAngle(yAxis, rng() * Math.PI);
    tmpMat.compose(tmpPos.set(Math.cos(a) * dist, -h * 0.35, Math.sin(a) * dist), tmpQuat, tmpScale.set(w, h, d));
    hills.setMatrixAt(i, tmpMat);
  }
  hills.instanceMatrix.needsUpdate = true;
  hills.castShadow = false;
  hills.receiveShadow = false;
  hills.name = 'hills';
  city.addDecor(hills);

  const islands: [number, number][] = [
    [165, -70],
    [190, 25],
    [175, 95],
  ];
  const rocks = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x6e8f6a, roughness: 1, flatShading: true }), islands.length);
  islands.forEach(([x, z], i) => {
    const w = 10 + rng() * 6;
    const h = 3 + rng() * 2;
    const d = 8 + rng() * 4;
    tmpQuat.setFromAxisAngle(yAxis, rng() * Math.PI);
    tmpMat.compose(tmpPos.set(x, -h * 0.35, z), tmpQuat, tmpScale.set(w, h, d));
    rocks.setMatrixAt(i, tmpMat);
    for (let k = 0; k < 2; k++) {
      const palm = createProp('palm', rng).mesh;
      palm.position.set(x + (rng() - 0.5) * 4, h * 0.55, z + (rng() - 0.5) * 3);
      city.addDecor(palm);
    }
  });
  rocks.instanceMatrix.needsUpdate = true;
  rocks.castShadow = false;
  rocks.receiveShadow = false;
  rocks.name = 'islands';
  city.addDecor(rocks);
}

// ---------------------------------------------------------------------------
// Prop placement
// ---------------------------------------------------------------------------

/** Scatter inside an axis-aligned rectangle (the beach strip is not square) */
function scatterIn(city: CityBuilder, kind: PropKind, x0: number, x1: number, z0: number, z1: number, count: number): void {
  for (let i = 0; i < count; i++) {
    for (let t = 0; t < 8; t++) {
      const x = x0 + city.rng() * (x1 - x0);
      const z = z0 + city.rng() * (z1 - z0);
      if (city.place(kind, x, z, city.rng() * Math.PI * 2)) break;
    }
  }
}

function populate(city: CityBuilder): void {
  const n = city.blocksPerAxis;
  const mid = (n - 1) / 2;

  const types: BlockType[][] = [];
  for (let i = 0; i < n; i++) {
    types.push([]);
    for (let j = 0; j < n; j++) {
      let t: BlockType;
      if (i === mid && j === mid) t = 'plaza';
      else if (i === n - 1) t = 'promenade';
      else {
        const r = city.rng();
        t = r < 0.3 ? 'resort' : r < 0.6 ? 'bungalows' : r < 0.85 ? 'palmgrove' : 'parking';
      }
      types[i].push(t);
    }
  }

  // 1) Landmarks, buggies on the boardwalks and boats along the shore claim their space first
  fillLighthouse(city);
  lifeguardTowers(city);
  boardwalkVehicles(city);
  shoreline(city);

  // 2) The beach east of the promenade, palm dunes on the other three sides
  fillBeachStrip(city);
  fillOuterBelt(city);

  // 3) Fill blocks
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const cx = city.blockCoords[i];
      const cz = city.blockCoords[j];
      switch (types[i][j]) {
        case 'plaza':
          fillPlaza(city);
          break;
        case 'promenade':
          fillPromenade(city, cx, cz);
          break;
        case 'resort':
          fillResort(city, cx, cz);
          break;
        case 'bungalows':
          fillBungalows(city, cx, cz);
          break;
        case 'palmgrove':
          fillPalmGrove(city, cx, cz);
          break;
        case 'parking':
          fillParking(city, cx, cz);
          break;
      }
      fillEdges(city, cx, cz);
    }
  }
}

function boardwalkVehicles(city: CityBuilder): void {
  const edge = beachEdge(city);
  const count = city.irange(10, 14);
  for (let k = 0; k < count; k++) {
    const road = city.roadCoords[Math.floor(city.rng() * city.roadCoords.length)];
    const along = -city.half + 12 + city.rng() * (city.size - 24);
    const lane = city.rng() < 0.5 ? -1.2 : 1.2;
    const flip = city.rng() < 0.5 ? Math.PI : 0;
    if (city.rng() < 0.5) city.place('buggy', road + lane, along, flip);
    else city.place('buggy', Math.min(along, edge - 6), road + lane, Math.PI / 2 + flip);
  }
}

/** Boats and jet skis pulled up on the sand along the water line */
function shoreline(city: CityBuilder): void {
  const shore = city.half;
  for (let z = -city.half + 5; z <= city.half - 5; z += 7 + city.rng() * 5) {
    const kind: PropKind = city.rng() < 0.55 ? 'jetski' : 'boat';
    const x = shore - 4.2 + city.rng() * 1.6;
    const rot = Math.PI / 2 + (city.rng() - 0.5) * 0.6;
    city.place(kind, x, z + (city.rng() - 0.5) * 2, rot);
  }
}

/** Lighthouse on its rock in the north-east corner of the beach */
function fillLighthouse(city: CityBuilder): void {
  const x = city.half - 12;
  const z = -city.half + 12;
  city.place('lighthouse', x, z);
  city.scatter('seagull', x, z, 5, 9);
  city.scatter('coconut', x - 8, z + 4, 2, 3);
}

/** Four lifeguard towers spread along the beach, ramps toward the water */
function lifeguardTowers(city: CityBuilder): void {
  for (const z of [-62, -21, 21, 62]) {
    city.place('lifeguard', city.half - 10, z + (city.rng() - 0.5) * 4, Math.PI / 2);
  }
}

/**
 * The beach: rows of umbrellas with loungers facing the water, lifeguard towers,
 * sandcastles, surfboards, tourists and gulls on the sand between promenade and shore.
 */
function fillBeachStrip(city: CityBuilder): void {
  const x0 = beachEdge(city) + 1.0;
  const x1 = city.half - 1.5;
  const z0 = -city.half + 2;
  const z1 = city.half - 2;
  for (let z = z0 + 2; z <= z1 - 2; z += 4.6) {
    for (const xr of [x0 + 2, x0 + 6.5, x0 + 11]) {
      if (city.rng() > 0.5) continue;
      const x = xr + (city.rng() - 0.5) * 1.4;
      const zz = z + (city.rng() - 0.5) * 1.2;
      city.place('umbrella', x, zz);
      if (city.rng() < 0.85) city.place('lounger', x + 1.35, zz - 1.3, Math.PI / 2);
      if (city.rng() < 0.7) city.place('lounger', x + 1.35, zz + 1.3, Math.PI / 2);
    }
  }
  scatterIn(city, 'sandcastle', x0, x1 - 4, z0, z1, 14);
  scatterIn(city, 'surfboard', x0, x1, z0, z1, 16);
  scatterIn(city, 'beachball', x0, x1, z0, z1, 14);
  scatterIn(city, 'tourist', x0, x1, z0, z1, 55);
  scatterIn(city, 'coconut', x0, x1 - 6, z0, z1, 10);
  scatterIn(city, 'seagull', x0, x1, z0, z1, 16);
  scatterIn(city, 'jetski', city.half - 10, city.half - 3, z0, z1, 3);
}

/** Palm dunes in the border strip on the west, north and south sides */
function fillOuterBelt(city: CityBuilder): void {
  const outerRoad = beachEdge(city);
  const beltMid = (outerRoad + city.half) / 2;
  const beltHalf = (city.half - outerRoad) / 2 - 0.6;
  if (beltHalf < 0.8) return;
  // Beach huts on the dunes, porches toward the city
  const hx = -beltMid;
  for (const hz of [-beltMid, -36, 36, beltMid]) city.place('bungalow', hx, hz, Math.PI / 2);
  for (let t = -city.half + 3; t <= city.half - 3; t += 3.2) {
    for (const side of [-1, 1]) {
      for (const axis of ['x', 'z'] as const) {
        // The east belt is the beach (see fillBeachStrip)
        if (axis === 'z' && side === 1) continue;
        if (axis === 'x' && t > outerRoad) continue;
        const r = city.rng();
        const kind: PropKind = r < 0.45 ? 'palm' : r < 0.62 ? 'coconut' : r < 0.8 ? 'tourist' : r < 0.92 ? 'umbrella' : 'sandcastle';
        const off = side * (beltMid + (city.rng() * 2 - 1) * beltHalf);
        const along = t + (city.rng() - 0.5) * 2;
        if (axis === 'x') city.place(kind, along, off);
        else city.place(kind, off, along);
      }
    }
  }
}

function fillPlaza(city: CityBuilder): void {
  const P = city.layout.plazaClear;
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
    city.place('palm', Math.cos(a) * 9.7, Math.sin(a) * 9.7);
  }
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const r = P + 1.4;
    city.place('umbrella', Math.cos(a) * r, Math.sin(a) * r);
    // Lounger beside it, facing the centre (backrest local -z → outward)
    city.place('lounger', Math.cos(a) * r + Math.sin(a) * 1.6, Math.sin(a) * r - Math.cos(a) * 1.6, -a - Math.PI / 2);
  }
  for (let k = 0; k < 6; k++) {
    const a = city.rng() * Math.PI * 2;
    const r = P + 0.6 + city.rng() * 2.2;
    city.place('tourist', Math.cos(a) * r, Math.sin(a) * r);
  }
  city.place('icecream', 9.4, 0.6, -Math.PI / 2);
  city.scatter('beachball', 0, 0, 2, 9);
  city.scatter('coconut', 0, 0, 2, 9);
  city.scatter('seagull', 0, 0, 2, 9);
}

function fillPromenade(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  const q = 4.75;
  const quadrants: [number, number][] = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];
  const barIdx = city.irange(0, 3);
  quadrants.forEach(([sx, sz], idx) => {
    if (idx === barIdx) city.place('bar', cx + sx * q, cz + sz * q, city.rng() * Math.PI * 2);
    else if (city.rng() < 0.55) city.place('icecream', cx + sx * q, cz + sz * q, city.rng() < 0.5 ? 0 : Math.PI / 2);
  });
  city.scatter('palm', cx, cz, city.irange(6, 8), INTERIOR);
  city.scatter('umbrella', cx, cz, 2, INTERIOR);
  city.scatter('lounger', cx, cz, 2, INTERIOR);
  city.scatter('surfboard', cx, cz, 2, INTERIOR);
  city.scatter('tourist', cx, cz, city.irange(7, 10), INTERIOR);
  city.scatter('coconut', cx, cz, city.irange(2, 3), INTERIOR);
  city.scatter('beachball', cx, cz, 1, INTERIOR);
  city.scatter('seagull', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('buggy', cx, cz, 1, INTERIOR - 1);
}

function fillResort(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  // Hotel with its entrance facing the ocean (+x); footprint 12 × 8 turns into 8 (x) × 12 (z)
  city.place('hotel', cx, cz, Math.PI / 2, { footprint: 12, depth: 8, storeys: city.irange(4, 7) });
  // Pool deck east of the hotel (decor + blocker)
  const px = cx + 7.0;
  const deck = new THREE.Mesh(
    new THREE.PlaneGeometry(3.6, 6.2).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xf1e9d8, roughness: 0.9 }),
  );
  deck.position.set(px, 0.03, cz);
  city.addOverlay(deck);
  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 5.0).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x3cc9e8, emissive: 0x1f8fb0, emissiveIntensity: 0.3, roughness: 0.3 }),
  );
  pool.position.set(px, 0.04, cz);
  city.addOverlay(pool);
  city.addBlocker(px, cz, 1.8, 3.1);
  for (const dz of [-1.5, 1.5]) {
    city.place('lounger', px - 2.4, cz + dz, Math.PI / 2);
    city.place('lounger', px + 2.4, cz + dz, -Math.PI / 2);
  }
  city.place('umbrella', px, cz - 4.0);
  city.place('umbrella', px, cz + 4.0);
  city.scatter('palm', cx, cz, city.irange(4, 6), INTERIOR);
  city.scatter('tourist', cx, cz, city.irange(5, 7), INTERIOR);
  city.place('buggy', cx - 7.5, cz - 6, 0);
  city.place('buggy', cx - 7.5, cz + 6, Math.PI);
  city.scatter('coconut', cx, cz, 2, INTERIOR);
  city.scatter('seagull', cx, cz, 1, INTERIOR);
}

function fillBungalows(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  const q = 4.75;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // Porch toward the nearest boardwalk
      const rot = city.rng() < 0.5 ? (sz > 0 ? 0 : Math.PI) : sx > 0 ? Math.PI / 2 : -Math.PI / 2;
      city.place('bungalow', cx + sx * q, cz + sz * q, rot);
    }
  }
  city.scatter('palm', cx, cz, city.irange(5, 7), INTERIOR);
  city.scatter('lounger', cx, cz, city.irange(2, 3), INTERIOR);
  city.scatter('umbrella', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('tourist', cx, cz, city.irange(3, 5), INTERIOR);
  city.scatter('coconut', cx, cz, city.irange(2, 3), INTERIOR);
  city.scatter('beachball', cx, cz, 1, INTERIOR);
  city.scatter('seagull', cx, cz, city.irange(0, 1), INTERIOR);
}

function fillPalmGrove(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  city.scatter('palm', cx, cz, city.irange(14, 18), INTERIOR);
  city.scatter('coconut', cx, cz, city.irange(4, 6), INTERIOR);
  city.scatter('tourist', cx, cz, city.irange(6, 9), INTERIOR);
  city.scatter('umbrella', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('lounger', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('beachball', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('seagull', cx, cz, city.irange(2, 3), INTERIOR);
  city.scatter('sandcastle', cx, cz, city.irange(0, 1), INTERIOR);
}

function fillParking(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  for (const rowZ of [-6.2, 0, 6.2]) {
    for (let slot = -3; slot <= 3; slot++) {
      if (city.rng() > 0.74) continue;
      const flip = city.rng() < 0.5 ? Math.PI : 0;
      city.place('buggy', cx + slot * 2.55, cz + rowZ, flip);
    }
  }
  city.scatter('jetski', cx, cz, 2, INTERIOR - 1);
  city.place('palm', cx - 8.6, cz - 8.6);
  city.place('palm', cx + 8.6, cz + 8.6);
  city.scatter('tourist', cx, cz, city.irange(2, 4), INTERIOR);
  city.scatter('coconut', cx, cz, 1, INTERIOR);
}

/** Palms, tourists and parked buggies along the boardwalk edges of a block */
function fillEdges(city: CityBuilder, cx: number, cz: number): void {
  const { block: BLOCK, sidewalk: SIDEWALK } = city.layout;
  const walk = BLOCK / 2 - SIDEWALK / 2;
  const curb = BLOCK / 2 + 1.0;
  const sides: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const [sx, sz] of sides) {
    const alongX = sx === 0;
    const at = (t: number, off: number): [number, number] =>
      alongX ? [cx + t, cz + sz * off] : [cx + sx * off, cz + t];

    for (const t of [-6.5, 6.5]) {
      const [x, z] = at(t, walk);
      city.place('palm', x, z);
    }
    if (city.rng() < 0.5) {
      const [x, z] = at(alongX ? sz * 9.6 : sx * 9.6, walk);
      const r = city.rng();
      city.place(r < 0.4 ? 'beachball' : r < 0.75 ? 'coconut' : 'surfboard', x, z, city.rng() * Math.PI * 2);
    }
    if (city.rng() < 0.35) {
      const [x, z] = at((city.rng() * 2 - 1) * 7, walk - 0.6);
      city.place('umbrella', x, z);
      city.place('lounger', x + (alongX ? 1.4 : 0), z + (alongX ? 0 : 1.4), alongX ? Math.PI / 2 : 0);
    }
    const tourists = city.irange(2, 5);
    for (let k = 0; k < tourists; k++) {
      const [x, z] = at((city.rng() * 2 - 1) * 9, walk + (city.rng() - 0.5) * 0.6);
      city.place('tourist', x, z);
    }
    for (let t = -8.2; t <= 8.3; t += 5.4) {
      if (city.rng() > 0.62) continue;
      const [x, z] = at(t, curb);
      const flip = city.rng() < 0.5 ? Math.PI : 0;
      city.place('buggy', x, z, (alongX ? Math.PI / 2 : 0) + flip);
    }
  }
}

/** Starter food: tourists strolling on the boardwalks, coconuts, beach balls and seagulls */
function fillStreets(city: CityBuilder): void {
  const { road: ROAD, sidewalk: SIDEWALK } = city.layout;
  const span = city.size - 12;
  const humans = 270;
  const small = 80;
  for (let i = 0; i < humans + small; i++) {
    const kind: PropKind =
      i < humans ? 'tourist' : city.rng() < 0.5 ? 'coconut' : city.rng() < 0.5 ? 'beachball' : 'seagull';
    for (let t = 0; t < 6; t++) {
      const road = city.roadCoords[Math.floor(city.rng() * city.roadCoords.length)];
      const along = (city.rng() - 0.5) * span;
      const lane = (city.rng() - 0.5) * (ROAD + SIDEWALK * 2 - 0.6);
      const x = city.rng() < 0.5 ? road + lane : along;
      const z = x === along ? road + lane : along;
      if (city.place(kind, x, z, city.rng() * Math.PI * 2)) break;
    }
  }
}

// ---------------------------------------------------------------------------
// Ocean + pier
// ---------------------------------------------------------------------------

function extras(city: CityBuilder, scene: THREE.Scene): ThemeExtras {
  const shoreX = city.half;
  const ocean = getOcean(shoreX);
  const sea = new THREE.Mesh(ocean.geometry, ocean.material);
  sea.position.set(shoreX + 82, 0.06, 0);
  sea.renderOrder = 2;
  sea.receiveShadow = false;
  sea.frustumCulled = false;
  sea.name = 'ocean';
  sea.userData['isGroundLayer'] = false;
  scene.add(sea);

  // Pier: plank deck on posts with a railing and a bar at the far end
  const pier = new THREE.Group();
  pier.name = 'pier';
  const mat = getPlankMaterial();
  const deckY = 1.3;
  const deck = new THREE.Mesh(boardwalkGeo(PIER_WIDTH, PIER_LENGTH, true), mat);
  deck.position.set(PIER_START + PIER_LENGTH / 2, deckY, PIER_Z);
  deck.receiveShadow = true;
  deck.castShadow = true;
  pier.add(deck);
  const endX = PIER_START + PIER_LENGTH + 3.5;
  const platform = new THREE.Mesh(boardwalkGeo(10, 10, false), mat);
  platform.position.set(endX, deckY + 0.005, PIER_Z);
  platform.receiveShadow = true;
  platform.castShadow = true;
  pier.add(platform);

  const postGeo = new THREE.CylinderGeometry(0.24, 0.28, 2.4, 7);
  const railGeo = new THREE.BoxGeometry(0.1, 1.0, 0.1).translate(0, 0.5, 0);
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8d6540, roughness: 0.95 });
  const posts: [number, number][] = [];
  const rails: [number, number][] = [];
  for (let x = PIER_START + 1.5; x <= endX + 4.5; x += 4) {
    const hw = x > endX - 5 ? 4.6 : PIER_WIDTH / 2 - 0.4;
    posts.push([x, PIER_Z - hw], [x, PIER_Z + hw]);
    rails.push([x, PIER_Z - hw - 0.1], [x, PIER_Z + hw + 0.1]);
  }
  const postMesh = new THREE.InstancedMesh(postGeo, woodMat, posts.length);
  posts.forEach(([x, z], i) => {
    tmpMat.compose(tmpPos.set(x, deckY - 1.2, z), tmpQuat.identity(), tmpScale.set(1, 1, 1));
    postMesh.setMatrixAt(i, tmpMat);
  });
  postMesh.instanceMatrix.needsUpdate = true;
  postMesh.castShadow = true;
  pier.add(postMesh);
  const railMesh = new THREE.InstancedMesh(railGeo, woodMat, rails.length);
  rails.forEach(([x, z], i) => {
    tmpMat.compose(tmpPos.set(x, deckY, z), tmpQuat.identity(), tmpScale.set(1, 1, 1));
    railMesh.setMatrixAt(i, tmpMat);
  });
  railMesh.instanceMatrix.needsUpdate = true;
  railMesh.castShadow = true;
  pier.add(railMesh);
  for (const side of [-1, 1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(PIER_LENGTH - 6, 0.08, 0.08), woodMat);
    bar.position.set(PIER_START + (PIER_LENGTH - 6) / 2, deckY + 0.95, PIER_Z + side * (PIER_WIDTH / 2 - 0.3));
    bar.castShadow = true;
    pier.add(bar);
  }

  // Non-swallowable dressing: bar hut at the end, strolling tourists, gulls
  const hut = createProp('bar', city.rng).mesh;
  hut.position.set(endX, deckY, PIER_Z);
  hut.rotation.y = -Math.PI / 2;
  pier.add(hut);
  for (let k = 0; k < 6; k++) {
    const tourist = createProp('tourist', city.rng).mesh;
    tourist.position.set(PIER_START + 5 + k * 8 + city.rng() * 3, deckY, PIER_Z + (city.rng() - 0.5) * 2.6);
    pier.add(tourist);
  }
  for (let k = 0; k < 3; k++) {
    const gull = createProp('seagull', city.rng).mesh;
    gull.position.set(PIER_START + 10 + k * 16, deckY, PIER_Z + (city.rng() - 0.5) * 6);
    pier.add(gull);
  }
  city.addDecor(pier);

  const uniforms = ocean.uniforms;
  return {
    update(dt: number): void {
      uniforms.uTime.value += dt;
    },
  };
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

export const SUNSET_COVE: MapTheme = {
  id: 'sunset-cove',
  name: 'Sunset Cove',
  tagline: 'Golden-hour beach resort with palms, a pier and pastel hotels.',
  swatch: [0xff9a5c, 0x2ec4d6],

  sky: 0xf7b992,
  fogNear: 70,
  fogFar: 250,
  ground: 0xe6c89a,
  groundPatternStyle: 'sand',
  road: PLANK_COLOR,
  holeInner: 0x2a1a10,

  hemi: { sky: 0xffd7b0, ground: 0xc79a6a, intensity: 0.7 },
  sun: { color: 0xffb877, intensity: 2.5, position: [55, 38, -42] },
  fill: { color: 0x9fc8ff, intensity: 0.45, position: [-50, 40, 30] },
  toneMappingExposure: 1.0,
  bloomStrength: 0.2,

  menuFocus: [66, 0],

  buildRoads,
  buildSkyline,
  populate,
  fillStreets,
  extras,
};

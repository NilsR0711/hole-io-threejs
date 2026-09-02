/**
 * Low-poly mesh factory for the Sunset Cove props.
 *
 * Same conventions as Props.ts: every prop is assembled from cached primitives,
 * merged into one geometry per variant (vertex colours + vertex emissive) and
 * rendered with the shared PROP_MATERIAL. Origin at the base (y = 0 = ground).
 * Hotels use a balcony facade texture (one map + one emissive map per palette).
 */
import * as THREE from 'three';
import type { PropKind } from '../core/types';
import {
  boxGeo,
  cylGeo,
  cylXGeo,
  coneGeo,
  sphereGeo,
  capsuleGeo,
  cachedGeo,
  mergedMesh,
  facadeGeo,
  build,
  jitterScale,
  pickIdx,
  irange,
  type Part,
  type PropBuild,
  type PropHint,
} from './Props';

const BEACH_KINDS: ReadonlySet<PropKind> = new Set<PropKind>([
  'palm', 'umbrella', 'lounger', 'surfboard', 'beachball', 'sandcastle', 'coconut', 'seagull',
  'tourist', 'jetski', 'buggy', 'boat',
  'icecream', 'bar', 'lifeguard', 'bungalow', 'hotel', 'lighthouse',
]);

export function isBeachKind(kind: PropKind): boolean {
  return BEACH_KINDS.has(kind);
}

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

const UMBRELLA_PAIRS: readonly [number, number][] = [
  [0xffffff, 0xff4b5c],
  [0xffffff, 0x2f80ed],
  [0xfff176, 0xff6fae],
  [0x37d3c3, 0xffffff],
  [0xff9a3c, 0xffffff],
  [0x9b6bff, 0xffe066],
];
const CUSHION_COLORS = [0x2f80ed, 0xff6f91, 0x37d3c3, 0xffd166, 0xff8f5c, 0x8fd3f4];
const BOARD_COLORS = [0xff5c8a, 0x29c6f6, 0xffe14d, 0x4ade80, 0xff8c42, 0xa78bfa, 0xf8fafc];
const BALL_TRIOS: readonly [number, number, number][] = [
  [0xff4b5c, 0x2f80ed, 0xffd166],
  [0xff6fae, 0x37d3c3, 0xff9a3c],
  [0x4ade80, 0xa78bfa, 0xff5c8a],
];
const SWIM_COLORS = [0xff4b5c, 0x2f80ed, 0xffd166, 0x37d3c3, 0xff6fae, 0xa78bfa, 0xff8c42, 0x4ade80];
const SHIRT_COLORS = [0xff7f50, 0x40c4ff, 0xffeb3b, 0x69f0ae, 0xff4081, 0xffffff];
const SKIN_COLORS = [0xf5cba7, 0xe0ac69, 0xc68642, 0x8d5524, 0xffe0bd];
const VEHICLE_COLORS = [0xff5252, 0x40c4ff, 0xffd740, 0x69f0ae, 0xff9100, 0xe040fb, 0xf5f5f5, 0x26c6da, 0xff4081, 0x7c4dff];
const BOAT_STRIPES = [0x2f80ed, 0xff4b5c, 0x14b8a6, 0xf59e0b];
const BUNGALOW_WALLS = [0xfff4e6, 0xd9f2ff, 0xffe1e9, 0xe8f8e0, 0xfff3c4, 0xf3e5ff];
const HOTEL_PALETTES: HotelPalette[] = [
  { wall: '#fbfbf9', slab: '#f0c9b8', rail: '#ffffff', glass: '#9fd8f5', glow: '#ffd9a0', litRatio: 0.35 },
  { wall: '#f7fbfa', slab: '#b8e6d8', rail: '#ffffff', glass: '#a7dcf7', glow: '#ffe0b0', litRatio: 0.3 },
  { wall: '#fff8ee', slab: '#f7d9a2', rail: '#ffffff', glass: '#9cd3f2', glow: '#ffd898', litRatio: 0.4 },
  { wall: '#fdf2f4', slab: '#f5b8c8', rail: '#ffffff', glass: '#a8dcf6', glow: '#ffd6a6', litRatio: 0.35 },
];

const SAND = 0xe6c690;
const SAND_DARK = 0xd0ab72;
const WOOD_PALE = 0xe6d3b3;
const WOOD = 0xb98a58;
const WOOD_DARK = 0x7a5432;
const TRUNK_A = 0x9b7653;
const TRUNK_B = 0x86643f;
const FROND = 0x3fa34d;
const FROND_2 = 0x5cc46a;
const THATCH = 0xd1ac5e;
const THATCH_DARK = 0xa8823f;
const WHITE = 0xfafafa;
const CREAM = 0xfff6ea;
const CHROME = 0xcfd8dc;
const RUBBER = 0x1b1b20;
const GLASS = 0xbfe9ff;
const HEADLIGHT = 0xfff3c0;
const TAILLIGHT = 0xff3b3b;

interface HotelPalette {
  wall: string;
  slab: string;
  rail: string;
  glass: string;
  glow: string;
  litRatio: number;
}

// ---------------------------------------------------------------------------
// Extra primitives
// ---------------------------------------------------------------------------

/** Cone slice (one of `n` wedges), base at y=0 – for striped canopies */
function coneWedge(r: number, h: number, i: number, n: number): THREE.BufferGeometry {
  return cachedGeo(`wedge:${r}:${h}:${i}:${n}`, () => {
    const step = (Math.PI * 2) / n;
    return new THREE.ConeGeometry(r, h, 1, 1, false, i * step, step).translate(0, h / 2, 0);
  });
}
/** Sphere slice (one of `n` longitudinal wedges), centered – for beach balls */
function sphereWedge(r: number, i: number, n: number): THREE.BufferGeometry {
  return cachedGeo(`swedge:${r}:${i}:${n}`, () => {
    const step = (Math.PI * 2) / n;
    return new THREE.SphereGeometry(r, 3, 6, i * step, step);
  });
}

function pushWheels(parts: Part[], r: number, w: number, xs: number, zs: readonly number[]): void {
  const geo = cylXGeo(r, w, 10);
  for (const z of zs) {
    parts.push({ geo, color: RUBBER, x: -xs, y: r, z });
    parts.push({ geo, color: RUBBER, x: xs, y: r, z });
  }
}

function pushLights(parts: Part[], halfW: number, y: number, zFront: number, zBack: number, size = 0.3): void {
  const headGeo = boxGeo(size, size * 0.5, 0.08);
  const tailGeo = boxGeo(size, size * 0.4, 0.08);
  parts.push({ geo: headGeo, color: HEADLIGHT, emissive: 0xfff0c0, ei: 2, x: -halfW + size * 0.7, y, z: zFront });
  parts.push({ geo: headGeo, color: HEADLIGHT, emissive: 0xfff0c0, ei: 2, x: halfW - size * 0.7, y, z: zFront });
  parts.push({ geo: tailGeo, color: TAILLIGHT, emissive: 0xff2020, ei: 1.5, x: -halfW + size * 0.7, y, z: zBack });
  parts.push({ geo: tailGeo, color: TAILLIGHT, emissive: 0xff2020, ei: 1.5, x: halfW - size * 0.7, y, z: zBack });
}

// ---------------------------------------------------------------------------
// Small props
// ---------------------------------------------------------------------------

function makePalm(rng: () => number): PropBuild {
  const variant = irange(rng, 0, 2);
  const segs = 6;
  const segH = 1.15;
  const lean = 0.05 + variant * 0.03;
  const parts: Part[] = [];
  let x = 0;
  let y = 0;
  let tilt = 0.04;
  for (let i = 0; i < segs; i++) {
    const r0 = 0.22 - i * 0.015;
    parts.push({ geo: cylGeo(r0 - 0.015, r0, segH + 0.1, 6), color: i % 2 ? TRUNK_A : TRUNK_B, x, y, rotZ: -tilt });
    x += Math.sin(tilt) * segH;
    y += Math.cos(tilt) * segH;
    tilt += lean;
  }
  const frond = coneGeo(0.55, 2.9, 4);
  const n = 8;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + variant * 0.3;
    const droop = -1.85 - (i % 2) * 0.25;
    parts.push({ geo: frond, color: i % 2 ? FROND : FROND_2, x, y: y - 0.05, rotY: a, rotZ: droop, sx: 0.3 });
  }
  // Crown + coconuts
  parts.push({ geo: sphereGeo(0.32, 7), color: FROND, x, y: y + 0.05 });
  const nut = sphereGeo(0.15, 6);
  parts.push({ geo: nut, color: 0x6b4a2b, x: x + 0.18, y: y - 0.25, z: 0.12 });
  parts.push({ geo: nut, color: 0x7d5733, x: x - 0.14, y: y - 0.28, z: -0.14 });
  parts.push({ geo: nut, color: 0x6b4a2b, x: x + 0.02, y: y - 0.3, z: 0.2 });
  return jitterScale(build(mergedMesh(`palm:${variant}`, parts), 1.1, 1.1, y + 0.6, 6), rng, 0.85, 1.15);
}

function makeUmbrella(rng: () => number): PropBuild {
  const pi = pickIdx(UMBRELLA_PAIRS.length, rng);
  const [c1, c2] = UMBRELLA_PAIRS[pi];
  const parts: Part[] = [{ geo: cylGeo(0.04, 0.05, 2.1, 6), color: 0xf2efe6 }];
  for (let i = 0; i < 8; i++) parts.push({ geo: coneWedge(1.35, 0.52, i, 8), color: i % 2 ? c1 : c2, y: 1.72 });
  parts.push({ geo: sphereGeo(0.07, 6), color: 0xf2efe6, y: 2.28 });
  return jitterScale(build(mergedMesh(`umbrella:${pi}`, parts), 0.5, 0.5, 2.35, 2), rng, 0.9, 1.1);
}

function makeLounger(rng: () => number): PropBuild {
  const ci = pickIdx(CUSHION_COLORS.length, rng);
  const cushion = CUSHION_COLORS[ci];
  const leg = boxGeo(0.08, 0.3, 0.08);
  const parts: Part[] = [
    { geo: leg, color: WHITE, x: -0.32, z: -0.7 },
    { geo: leg, color: WHITE, x: 0.32, z: -0.7 },
    { geo: leg, color: WHITE, x: -0.32, z: 0.75 },
    { geo: leg, color: WHITE, x: 0.32, z: 0.75 },
    { geo: boxGeo(0.05, 0.05, 1.75), color: WHITE, x: -0.38, y: 0.28, z: 0.1 },
    { geo: boxGeo(0.05, 0.05, 1.75), color: WHITE, x: 0.38, y: 0.28, z: 0.1 },
    { geo: boxGeo(0.72, 0.1, 1.3), color: cushion, y: 0.3, z: 0.25 },
    // Raised backrest (hinged at z = -0.4, leaning toward -z)
    { geo: boxGeo(0.72, 0.08, 0.75), color: cushion, y: 0.59, z: -0.63, rotX: 0.9 },
  ];
  return build(mergedMesh(`lounger:${ci}`, parts), 0.42, 1.0, 0.95, 3);
}

function makeSurfboard(rng: () => number): PropBuild {
  const ci = pickIdx(BOARD_COLORS.length, rng);
  const si = (ci + 3) % BOARD_COLORS.length;
  const parts: Part[] = [
    { geo: sphereGeo(1, 10), color: BOARD_COLORS[ci], y: 1.1, rotX: 0.12, sx: 0.27, sy: 1.1, sz: 0.07 },
    { geo: boxGeo(0.09, 1.7, 0.17), color: BOARD_COLORS[si], y: 1.1, rotX: 0.12 },
    { geo: boxGeo(0.06, 0.55, 0.05), color: BOARD_COLORS[ci], y: 1.1, rotX: 0.12, x: -0.19 },
  ];
  return build(mergedMesh(`surfboard:${ci}`, parts), 0.3, 0.22, 2.2, 3);
}

function makeBeachBall(rng: () => number): PropBuild {
  const ti = pickIdx(BALL_TRIOS.length, rng);
  const trio = BALL_TRIOS[ti];
  const parts: Part[] = [];
  for (let i = 0; i < 6; i++) parts.push({ geo: sphereWedge(0.36, i, 6), color: i % 2 ? trio[(i >> 1) % 3] : WHITE, y: 0.36 });
  return jitterScale(build(mergedMesh(`beachball:${ti}`, parts), 0.36, 0.36, 0.72, 1), rng, 0.85, 1.1);
}

function makeSandcastle(rng: () => number): PropBuild {
  const variant = irange(rng, 0, 1);
  const tower = cylGeo(0.17, 0.2, 0.9, 7);
  const roof = coneGeo(0.23, 0.3, 7);
  const parts: Part[] = [
    { geo: boxGeo(1.5, 0.32, 1.5), color: SAND_DARK },
    { geo: boxGeo(1.1, 0.5, 1.1), color: SAND, y: 0.32 },
    { geo: cylGeo(0.27, 0.31, 1.2, 8), color: SAND, y: 0.8 },
    { geo: coneGeo(0.33, 0.42, 8), color: SAND_DARK, y: 2.0 },
    { geo: boxGeo(0.03, 0.5, 0.03), color: WOOD_DARK, y: 2.4 },
    { geo: boxGeo(0.24, 0.15, 0.02), color: variant ? 0x2f80ed : 0xff4b5c, x: 0.13, y: 2.75 },
  ];
  for (const [sx, sz] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const) {
    parts.push({ geo: tower, color: SAND, x: sx * 0.5, y: 0.32, z: sz * 0.5 });
    parts.push({ geo: roof, color: SAND_DARK, x: sx * 0.5, y: 1.22, z: sz * 0.5 });
  }
  return jitterScale(build(mergedMesh(`sandcastle:${variant}`, parts), 0.78, 0.78, 2.9, 2), rng, 0.8, 1.05);
}

function makeCoconut(rng: () => number): PropBuild {
  const parts: Part[] = [
    { geo: sphereGeo(0.23, 8), color: 0x6b4a2b, y: 0.21, sy: 0.9 },
    { geo: sphereGeo(0.09, 6), color: 0x4a3018, x: 0.1, y: 0.33, z: 0.12 },
  ];
  return jitterScale(build(mergedMesh('coconut', parts), 0.25, 0.25, 0.45, 1), rng, 0.85, 1.1);
}

/** Small white v-shape hovering ~4 units above the ground – decorative, low mass */
function makeSeagull(rng: () => number): PropBuild {
  const h = 3.9 + rng() * 0.5;
  const wing = boxGeo(0.55, 0.03, 0.17);
  const parts: Part[] = [
    { geo: sphereGeo(0.13, 7), color: WHITE, y: h, sx: 0.9, sy: 0.7, sz: 1.6 },
    { geo: sphereGeo(0.08, 6), color: WHITE, y: h + 0.06, z: 0.22 },
    { geo: boxGeo(0.05, 0.04, 0.12), color: 0xffa726, y: h + 0.04, z: 0.34 },
    { geo: wing, color: 0xececec, x: 0.3, y: h + 0.13, rotZ: 0.42 },
    { geo: wing, color: 0xececec, x: -0.3, y: h + 0.13, rotZ: -0.42 },
    { geo: boxGeo(0.16, 0.02, 0.18), color: 0xdcdcdc, y: h, z: -0.26 },
  ];
  const key = `seagull:${Math.round(h * 10)}`;
  const b = build(mergedMesh(key, parts), 0.35, 0.3, h + 0.3, 0.5);
  b.mesh.rotation.y = rng() * Math.PI * 2;
  return b;
}

function makeTourist(rng: () => number): PropBuild {
  const si = pickIdx(SWIM_COLORS.length, rng);
  const ki = pickIdx(SKIN_COLORS.length, rng);
  const hat = rng() < 0.45;
  const shirt = rng() < 0.4;
  const swim = SWIM_COLORS[si];
  const skin = SKIN_COLORS[ki];
  const top = shirt ? SHIRT_COLORS[si % SHIRT_COLORS.length] : skin;
  const parts: Part[] = [
    { geo: boxGeo(0.13, 0.5, 0.2), color: skin, x: -0.085 },
    { geo: boxGeo(0.13, 0.5, 0.2), color: skin, x: 0.085 },
    { geo: boxGeo(0.42, 0.32, 0.26), color: swim, y: 0.5 },
    { geo: capsuleGeo(0.19, 0.4), color: top, y: 1.1 },
    { geo: capsuleGeo(0.06, 0.4), color: skin, x: -0.26, y: 1.08 },
    { geo: capsuleGeo(0.06, 0.4), color: skin, x: 0.26, y: 1.08 },
    { geo: sphereGeo(0.15, 8), color: skin, y: 1.62 },
  ];
  if (hat) {
    parts.push({ geo: cylGeo(0.3, 0.3, 0.03, 10), color: 0xe9d18b, y: 1.7 });
    parts.push({ geo: cylGeo(0.15, 0.17, 0.13, 8), color: 0xe9d18b, y: 1.71 });
    parts.push({ geo: cylGeo(0.175, 0.175, 0.04, 8), color: swim, y: 1.72 });
  }
  const key = `tourist:${si}:${ki}:${hat ? 'h' : ''}${shirt ? 's' : ''}`;
  return jitterScale(build(mergedMesh(key, parts), 0.3, 0.3, 1.8, 1), rng, 0.9, 1.08);
}

// ---------------------------------------------------------------------------
// Vehicles
// ---------------------------------------------------------------------------

function makeJetSki(rng: () => number): PropBuild {
  const ci = pickIdx(VEHICLE_COLORS.length, rng);
  const paint = VEHICLE_COLORS[ci];
  const parts: Part[] = [
    { geo: boxGeo(0.9, 0.45, 2.4), color: paint, y: 0.2 },
    { geo: sphereGeo(0.45, 8), color: paint, y: 0.42, z: 1.2, sy: 0.5, sz: 1.2 },
    { geo: boxGeo(0.92, 0.12, 1.4), color: WHITE, y: 0.45, z: -0.2 },
    { geo: boxGeo(0.5, 0.3, 1.2), color: RUBBER, y: 0.65, z: -0.3 },
    { geo: boxGeo(0.05, 0.4, 0.05), color: 0x333338, y: 0.65, z: 0.55 },
    { geo: boxGeo(0.6, 0.05, 0.05), color: 0x333338, y: 1.05, z: 0.55 },
  ];
  return build(mergedMesh(`jetski:${ci}`, parts), 0.5, 1.3, 1.1, 20);
}

function makeBoat(rng: () => number): PropBuild {
  const si = pickIdx(BOAT_STRIPES.length, rng);
  const stripe = BOAT_STRIPES[si];
  const parts: Part[] = [
    { geo: boxGeo(2.0, 0.9, 4.4), color: WHITE, y: 0.15 },
    { geo: boxGeo(2.04, 0.18, 4.4), color: stripe, y: 0.72 },
    // Bow: square cone tipped forward (+z), squashed to the hull height
    { geo: coneGeo(1.42, 1.5, 4), color: WHITE, y: 0.6, z: 2.2, rotX: Math.PI / 2, rotY: Math.PI / 4, sz: 0.45 },
    { geo: boxGeo(1.7, 0.3, 3.4), color: 0x2b3a4a, y: 0.76, z: -0.3 },
    { geo: boxGeo(1.5, 0.15, 0.4), color: 0xf1e7d0, y: 1.0, z: -1.2 },
    { geo: boxGeo(1.5, 0.15, 0.4), color: 0xf1e7d0, y: 1.0, z: 0.6 },
    { geo: boxGeo(1.6, 0.4, 0.05), color: GLASS, y: 1.05, z: 1.5, rotX: -0.3 },
    { geo: boxGeo(0.5, 0.7, 0.4), color: 0x22262e, y: 0.55, z: -2.35 },
  ];
  return build(mergedMesh(`boat:${si}`, parts), 1.1, 3.7, 1.6, 60);
}

function makeBuggy(rng: () => number): PropBuild {
  const ci = pickIdx(VEHICLE_COLORS.length, rng);
  const bi = pickIdx(BOARD_COLORS.length, rng);
  const withBoard = rng() < 0.5;
  const paint = VEHICLE_COLORS[ci];
  const parts: Part[] = [
    { geo: boxGeo(1.7, 0.55, 3.4), color: paint, y: 0.34 },
    { geo: boxGeo(1.5, 0.3, 1.2), color: paint, y: 0.89, z: 1.0 },
    { geo: boxGeo(0.7, 0.45, 0.6), color: RUBBER, x: -0.42, y: 0.89, z: -0.3 },
    { geo: boxGeo(0.7, 0.45, 0.6), color: RUBBER, x: 0.42, y: 0.89, z: -0.3 },
    { geo: boxGeo(1.55, 0.55, 0.06), color: GLASS, y: 1.05, z: 0.4, rotX: -0.35 },
    { geo: boxGeo(0.08, 0.9, 0.08), color: CHROME, x: -0.75, y: 0.89, z: -0.95 },
    { geo: boxGeo(0.08, 0.9, 0.08), color: CHROME, x: 0.75, y: 0.89, z: -0.95 },
    { geo: boxGeo(1.58, 0.08, 0.08), color: CHROME, y: 1.75, z: -0.95 },
  ];
  if (withBoard) {
    parts.push({ geo: boxGeo(0.4, 0.06, 2.3), color: BOARD_COLORS[bi], y: 1.85, z: -0.4, rotY: 0.08 });
  }
  pushWheels(parts, 0.4, 0.32, 0.88, [1.15, -1.15]);
  pushLights(parts, 0.85, 0.62, 1.7, -1.7);
  return build(mergedMesh(`buggy:${ci}:${withBoard ? bi : 'x'}`, parts), 0.95, 1.75, 1.9, 25);
}

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

function makeIceCream(rng: () => number): PropBuild {
  const variant = irange(rng, 0, 1);
  const accent = variant ? 0xff8fb1 : 0x5fd3ff;
  const parts: Part[] = [
    { geo: boxGeo(1.7, 1.1, 1.0), color: CREAM, y: 0.35 },
    { geo: boxGeo(1.72, 0.12, 1.02), color: accent, y: 1.33 },
    { geo: boxGeo(0.9, 0.22, 0.5), color: 0xbfe9ff, y: 1.45, z: -0.15 },
    { geo: cylGeo(0.03, 0.03, 1.55, 6), color: CHROME, x: -0.8, y: 1.4, z: 0.4 },
    { geo: cylGeo(0.03, 0.03, 1.55, 6), color: CHROME, x: 0.8, y: 1.4, z: 0.4 },
    // Inverted waffle cone with two scoops on top of the canopy
    { geo: coneGeo(0.24, 0.6, 8), color: 0xd9a066, y: 3.55, rotX: Math.PI },
    { geo: sphereGeo(0.22, 8), color: accent, y: 3.68 },
    { geo: sphereGeo(0.19, 8), color: 0xbdf5c8, y: 3.98 },
  ];
  pushWheels(parts, 0.3, 0.14, 0.9, [-0.25, 0.25]);
  for (let i = 0; i < 6; i++) {
    parts.push({ geo: boxGeo(0.3, 0.06, 1.5), color: i % 2 ? accent : WHITE, x: -0.75 + i * 0.3, y: 2.9, z: 0.1 });
  }
  return build(mergedMesh(`icecream:${variant}`, parts), 1.0, 0.65, 4.2, 40);
}

function makeLifeguard(): PropBuild {
  const leg = boxGeo(0.16, 2.4, 0.16);
  const rail = boxGeo(2.8, 0.06, 0.06);
  const parts: Part[] = [
    { geo: leg, color: WOOD_PALE, x: -1.0, z: -1.0 },
    { geo: leg, color: WOOD_PALE, x: 1.0, z: -1.0 },
    { geo: leg, color: WOOD_PALE, x: -1.0, z: 1.0 },
    { geo: leg, color: WOOD_PALE, x: 1.0, z: 1.0 },
    { geo: boxGeo(0.06, 0.06, 2.2), color: WOOD_PALE, x: -1.0, y: 1.2 },
    { geo: boxGeo(0.06, 0.06, 2.2), color: WOOD_PALE, x: 1.0, y: 1.2 },
    { geo: boxGeo(2.8, 0.15, 2.8), color: 0xf3ead6, y: 2.4 },
    { geo: rail, color: WOOD_PALE, y: 3.1, z: 1.37 },
    { geo: rail, color: WOOD_PALE, y: 3.1, z: -1.37, rotY: Math.PI / 2 },
    { geo: boxGeo(2.2, 1.5, 1.8), color: WHITE, y: 2.55, z: -0.3 },
    { geo: boxGeo(0.7, 0.95, 0.05), color: 0x2c7fb8, x: -0.5, y: 2.75, z: 0.62 },
    { geo: boxGeo(0.5, 0.12, 0.05), color: 0xe8443a, x: 0.6, y: 3.35, z: 0.62 },
    { geo: boxGeo(0.12, 0.5, 0.05), color: 0xe8443a, x: 0.6, y: 3.16, z: 0.62 },
    { geo: boxGeo(2.6, 0.12, 2.2), color: 0xe8443a, y: 4.08, z: -0.3, rotX: 0.08 },
    // Ramp down to the sand (+z)
    { geo: boxGeo(0.9, 0.08, 3.5), color: WOOD_PALE, y: 1.2, z: 2.65, rotX: 0.77 },
    { geo: cylGeo(0.03, 0.03, 1.6, 6), color: CHROME, x: 1.2, y: 4.0, z: -1.2 },
    { geo: boxGeo(0.55, 0.32, 0.02), color: 0xffd166, x: 1.48, y: 5.35, z: -1.2 },
  ];
  return build(mergedMesh('lifeguard', parts), 1.6, 2.1, 5.7, 60);
}

function makeBar(rng: () => number): PropBuild {
  const variant = irange(rng, 0, 1);
  const post = cylGeo(0.1, 0.1, 3.0, 6);
  const stool = cylGeo(0.3, 0.28, 0.7, 7);
  const parts: Part[] = [
    { geo: cylGeo(2.9, 2.9, 0.15, 8), color: WOOD, rotY: Math.PI / 8 },
    { geo: cylGeo(2.0, 2.0, 1.05, 8), color: 0x8c5a33, y: 0.15, rotY: Math.PI / 8 },
    { geo: cylGeo(2.2, 2.2, 0.1, 8), color: 0xd8a86e, y: 1.2, rotY: Math.PI / 8 },
    { geo: coneGeo(3.95, 0.5, 8), color: THATCH_DARK, y: 3.7, rotY: Math.PI / 8 },
    { geo: coneGeo(3.9, 1.9, 8), color: THATCH, y: 3.9, rotY: Math.PI / 8 },
    { geo: sphereGeo(0.2, 6), color: THATCH_DARK, y: 5.8 },
    { geo: boxGeo(1.6, 0.42, 0.06), color: 0x2b2b30, emissive: variant ? 0xff9f6a : 0x7fe3ff, ei: 1.4, y: 3.15, z: 1.95 },
  ];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    parts.push({ geo: post, color: WOOD_DARK, x: Math.cos(a) * 1.7, y: 1.3, z: Math.sin(a) * 1.7 });
  }
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    parts.push({ geo: stool, color: 0xd9c3a0, x: Math.cos(a) * 2.7, z: Math.sin(a) * 2.7 });
  }
  const bottleColors = [0x37d3c3, 0xffd166, 0xff6f91, 0x4ade80, 0xff8c42];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.9;
    parts.push({ geo: boxGeo(0.14, 0.42, 0.14), color: bottleColors[i], x: Math.cos(a) * 1.0, y: 1.3, z: Math.sin(a) * 1.0 });
  }
  return build(mergedMesh(`bar:${variant}`, parts), 2.9, 2.9, 6.0, 120);
}

function makeBungalow(rng: () => number): PropBuild {
  const wi = pickIdx(BUNGALOW_WALLS.length, rng);
  const wall = BUNGALOW_WALLS[wi];
  const W = 5;
  const H = 2.6;
  const win = { color: 0x8fd3f4, emissive: 0xffd9a0, ei: 0.45 };
  const parts: Part[] = [
    { geo: boxGeo(5.6, 0.3, 6.5), color: WOOD, z: 0.35 },
    { geo: boxGeo(W, H, W), color: wall, y: 0.3, z: -0.4 },
    { geo: coneGeo(4.5, 0.35, 4), color: THATCH_DARK, y: 2.75, z: -0.4, rotY: Math.PI / 4 },
    { geo: coneGeo(4.4, 2.1, 4), color: THATCH, y: 2.9, z: -0.4, rotY: Math.PI / 4 },
    { geo: cylGeo(0.08, 0.08, 2.4, 6), color: WOOD_DARK, x: -2.2, y: 0.3, z: 3.2 },
    { geo: cylGeo(0.08, 0.08, 2.4, 6), color: WOOD_DARK, x: 2.2, y: 0.3, z: 3.2 },
    { geo: boxGeo(5.4, 0.15, 1.7), color: THATCH, y: 2.62, z: 2.75, rotX: 0.12 },
    { geo: boxGeo(0.9, 1.9, 0.08), color: 0x5a4632, y: 0.3, z: 2.14 },
    { geo: boxGeo(0.9, 0.8, 0.08), ...win, x: -1.6, y: 1.4, z: 2.14 },
    { geo: boxGeo(0.9, 0.8, 0.08), ...win, x: 1.6, y: 1.4, z: 2.14 },
    { geo: boxGeo(0.08, 0.8, 0.9), ...win, x: 2.54, y: 1.4, z: -0.6 },
    { geo: boxGeo(0.08, 0.8, 0.9), ...win, x: -2.54, y: 1.4, z: -0.6 },
    { geo: boxGeo(0.7, 0.5, 0.7), color: 0xd0c0a8, x: -1.9, y: 0.3, z: 2.8 },
  ];
  return build(mergedMesh(`bungalow:${wi}`, parts), 2.9, 3.35, 5.1, 250);
}

// ---- Hotel facade textures ------------------------------------------------

interface FacadeTextures {
  map: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

const hotelTexCache = new Map<number, FacadeTextures | null>();
const hotelMatCache = new Map<number, THREE.MeshStandardMaterial[]>();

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

/** 4 balcony bays × 4 storeys per tile: slab, railing bars, glass door */
function getHotelTextures(idx: number): FacadeTextures | null {
  const hit = hotelTexCache.get(idx);
  if (hit !== undefined) return hit;
  if (typeof document === 'undefined') {
    hotelTexCache.set(idx, null);
    return null;
  }
  const p = HOTEL_PALETTES[idx];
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
    hotelTexCache.set(idx, null);
    return null;
  }
  const [cMap, ctx] = a;
  const [cEm, ectx] = b;
  const rnd = patternRng(idx + 300);

  ctx.fillStyle = p.wall;
  ctx.fillRect(0, 0, size, size);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  for (let row = 0; row < 4; row++) {
    const y0 = row * cell;
    for (let col = 0; col < 4; col++) {
      const x0 = col * cell;
      // Glass door (upper part of the bay)
      const lit = rnd() < p.litRatio;
      ctx.fillStyle = p.glass;
      ctx.fillRect(x0 + 14, y0 + 8, cell - 28, 40);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x0 + 14, y0 + 8, 6, 40);
      if (lit) {
        ectx.fillStyle = p.glow;
        ectx.globalAlpha = 0.55 + rnd() * 0.3;
        ectx.fillRect(x0 + 14, y0 + 8, cell - 28, 40);
        ectx.globalAlpha = 1;
      }
      // Balcony slab (bottom of the bay) + railing bars above it
      ctx.fillStyle = p.slab;
      ctx.fillRect(x0 + 4, y0 + cell - 14, cell - 8, 10);
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(x0 + 4, y0 + cell - 4, cell - 8, 4);
      ctx.fillStyle = p.rail;
      ctx.fillRect(x0 + 4, y0 + cell - 30, cell - 8, 2);
      for (let k = 0; k < 7; k++) ctx.fillRect(x0 + 6 + k * 8.5, y0 + cell - 30, 1.5, 16);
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
  hotelTexCache.set(idx, tex);
  return tex;
}

function hotelMaterials(idx: number): THREE.MeshStandardMaterial[] {
  let set = hotelMatCache.get(idx);
  if (set) return set;
  const tex = getHotelTextures(idx);
  let side: THREE.MeshStandardMaterial;
  if (tex) {
    side = new THREE.MeshStandardMaterial({ map: tex.map, emissiveMap: tex.emissive, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.85, metalness: 0 });
  } else {
    side = new THREE.MeshStandardMaterial({ color: new THREE.Color(HOTEL_PALETTES[idx].wall), roughness: 0.85, flatShading: true });
  }
  const roof = new THREE.MeshStandardMaterial({ color: 0xe9e2d6, roughness: 0.95, flatShading: true });
  set = [side, side, roof, roof, side, side];
  hotelMatCache.set(idx, set);
  return set;
}

function makeHotel(rng: () => number, hint: PropHint): PropBuild {
  const g = new THREE.Group();
  const w = hint.footprint ?? 12;
  const d = hint.depth ?? hint.footprint ?? 8;
  const storeys = hint.storeys ?? irange(rng, 4, 7);
  const SH = 3.0;
  const H = storeys * SH;
  const pal = irange(rng, 0, HOTEL_PALETTES.length - 1);
  const facade = new THREE.Mesh(facadeGeo(w, H, d, storeys), hotelMaterials(pal));
  facade.castShadow = true;
  facade.receiveShadow = true;
  g.add(facade);
  const accent = [0xff8fa3, 0x5ad1c0, 0xf6c86a, 0xf29bb5][pal];
  const parts: Part[] = [
    { geo: boxGeo(w + 0.3, 0.35, d + 0.3), color: WHITE, y: H },
    // Rooftop pool + deck
    { geo: boxGeo(w * 0.4, 0.22, d * 0.4), color: 0x3cc9e8, emissive: 0x2aa7c9, ei: 0.35, x: -w * 0.12, y: H + 0.35 },
    { geo: boxGeo(1.4, 0.9, 1.4), color: 0xe9e2d6, x: w * 0.3, y: H + 0.35, z: -d * 0.25 },
    // Sign on the roof edge (faces +z)
    { geo: boxGeo(Math.min(5, w * 0.45), 0.9, 0.16), color: 0x2b2b30, emissive: accent, ei: 1.5, y: H + 0.6, z: d / 2 - 0.4 },
    // Entrance: glass front + canopy on two posts
    { geo: boxGeo(3.2, 2.9, 0.12), color: 0x9fdcff, emissive: 0xffe2b0, ei: 0.5, z: d / 2 + 0.02 },
    { geo: boxGeo(4.2, 0.2, 1.8), color: accent, y: 3.0, z: d / 2 + 0.9 },
    { geo: cylGeo(0.08, 0.08, 3.0, 6), color: WHITE, x: -1.8, z: d / 2 + 1.6 },
    { geo: cylGeo(0.08, 0.08, 3.0, 6), color: WHITE, x: 1.8, z: d / 2 + 1.6 },
  ];
  g.add(mergedMesh(`hdetail:${w}:${d}:${storeys}:${pal}`, parts));
  return build(g, w / 2, d / 2 + 0.6, H + 1.6, 900);
}

function makeLighthouse(): PropBuild {
  const parts: Part[] = [
    // Rocky base + platform
    { geo: cylGeo(5.4, 6.4, 1.2, 10), color: 0x8a8478 },
    { geo: cylGeo(3.0, 3.1, 0.5, 12), color: 0xd7d2c8, y: 1.2 },
    // Keeper's house on the rock
    { geo: boxGeo(3.2, 2.3, 2.8), color: WHITE, x: 4.0, y: 1.2, z: 0.6 },
    { geo: boxGeo(3.5, 0.3, 3.1), color: 0xd94b3d, x: 4.0, y: 3.5, z: 0.6 },
    { geo: boxGeo(0.7, 0.8, 0.08), color: 0x8fd3f4, emissive: 0xffd9a0, ei: 0.6, x: 4.0, y: 2.0, z: 2.02 },
    // Gallery, lamp room, dome
    { geo: cylGeo(2.0, 2.0, 0.3, 12), color: 0x2f3542, y: 19.7 },
    { geo: cylGeo(1.15, 1.2, 2.2, 10), color: 0xfff3c4, emissive: 0xffd36b, ei: 3.0, y: 20.0 },
    { geo: cylGeo(1.4, 1.4, 0.2, 10), color: 0x2f3542, y: 22.2 },
    { geo: sphereGeo(1.3, 10), color: 0xc0392b, y: 22.4, sy: 0.75 },
    { geo: cylGeo(0.06, 0.1, 1.2, 6), color: 0x2f3542, y: 23.3 },
  ];
  // Red / white bands, slightly tapering
  for (let i = 0; i < 6; i++) {
    const r = 1.75 - i * 0.08;
    parts.push({ geo: cylGeo(r - 0.08, r, 3.05, 12), color: i % 2 ? WHITE : 0xff4a3d, y: 1.7 + i * 3.0 });
  }
  // Gallery railing posts
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    parts.push({ geo: boxGeo(0.06, 0.8, 0.06), color: 0x2f3542, x: Math.cos(a) * 1.85, y: 20.0, z: Math.sin(a) * 1.85 });
  }
  return build(mergedMesh('lighthouse', parts), 5.0, 5.0, 24.5, 2500);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function createBeachProp(kind: PropKind, rng: () => number, hint: PropHint = {}): PropBuild {
  switch (kind) {
    case 'palm':
      return makePalm(rng);
    case 'umbrella':
      return makeUmbrella(rng);
    case 'lounger':
      return makeLounger(rng);
    case 'surfboard':
      return makeSurfboard(rng);
    case 'beachball':
      return makeBeachBall(rng);
    case 'sandcastle':
      return makeSandcastle(rng);
    case 'coconut':
      return makeCoconut(rng);
    case 'seagull':
      return makeSeagull(rng);
    case 'tourist':
      return makeTourist(rng);
    case 'jetski':
      return makeJetSki(rng);
    case 'buggy':
      return makeBuggy(rng);
    case 'boat':
      return makeBoat(rng);
    case 'icecream':
      return makeIceCream(rng);
    case 'lifeguard':
      return makeLifeguard();
    case 'bar':
      return makeBar(rng);
    case 'bungalow':
      return makeBungalow(rng);
    case 'hotel':
      return makeHotel(rng, hint);
    case 'lighthouse':
      return makeLighthouse();
    default:
      throw new Error(`BeachProps: "${kind}" is not a beach prop`);
  }
}

/** Number of cached hotel materials/textures (debug/stats) */
export function beachPropCacheStats(): { materials: number; textures: number } {
  let textures = 0;
  hotelTexCache.forEach((t) => {
    if (t) textures += 2;
  });
  return { materials: hotelMatCache.size * 2, textures };
}

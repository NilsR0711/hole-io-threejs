/**
 * Metro City – the original night-time map.
 *
 * Asphalt road grid with dashed lane markings, sidewalks, a glowing central plaza,
 * residential / downtown / park / parking blocks and a dark skyline silhouette on
 * the horizon. The generation order and every PRNG call are kept exactly as in the
 * original City.ts so the same seed produces the same city.
 */
import * as THREE from 'three';
import type { PropKind } from '../../core/types';
import type { CityBuilder, MapTheme } from './MapTheme';

type BlockType = 'residential' | 'downtown' | 'park' | 'parking' | 'plaza';

const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const yAxis = new THREE.Vector3(0, 1, 0);

const ROAD_COLOR = 0x1b1e26;

// ---------------------------------------------------------------------------
// Roads, sidewalks, plaza, skyline
// ---------------------------------------------------------------------------

function buildRoads(city: CityBuilder): void {
  const { road: ROAD, block: BLOCK, sidewalk: SIDEWALK, plazaClear: PLAZA_CLEAR } = city.layout;
  const size = city.size;
  const roadMat = new THREE.MeshStandardMaterial({ color: ROAD_COLOR, roughness: 0.95 });
  const alongZ = new THREE.PlaneGeometry(ROAD, size).rotateX(-Math.PI / 2);
  const alongX = new THREE.PlaneGeometry(size, ROAD).rotateX(-Math.PI / 2);
  for (const c of city.roadCoords) {
    const rz = new THREE.Mesh(alongZ, roadMat);
    rz.position.set(c, 0.02, 0);
    city.addOverlay(rz);
    const rx = new THREE.Mesh(alongX, roadMat);
    rx.position.set(0, 0.021, c);
    city.addOverlay(rx);
  }

  // Center line (dashed) – one InstancedMesh
  const dashPositions: { x: number; z: number; rot: number }[] = [];
  const isNearCrossing = (t: number): boolean => city.roadCoords.some((r) => Math.abs(t - r) < ROAD / 2 + 1.2);
  for (const c of city.roadCoords) {
    for (let t = -city.half + 2; t <= city.half - 2; t += 4) {
      if (isNearCrossing(t)) continue;
      dashPositions.push({ x: c, z: t, rot: 0 });
      dashPositions.push({ x: t, z: c, rot: Math.PI / 2 });
    }
  }
  const dashGeo = new THREE.BoxGeometry(0.16, 0.02, 1.8);
  const dashMat = new THREE.MeshStandardMaterial({ color: 0xe0d8b0, roughness: 0.8 });
  const dashes = new THREE.InstancedMesh(dashGeo, dashMat, dashPositions.length);
  dashPositions.forEach((d, i) => {
    tmpQuat.setFromAxisAngle(yAxis, d.rot);
    tmpMat.compose(tmpPos.set(d.x, 0.045, d.z), tmpQuat, tmpScale.set(1, 1, 1));
    dashes.setMatrixAt(i, tmpMat);
  });
  dashes.instanceMatrix.needsUpdate = true;
  city.addOverlay(dashes);

  // Sidewalks: four strips per block
  const strips: { x: number; z: number; rot: number; len: number }[] = [];
  for (const bx of city.blockCoords) {
    for (const bz of city.blockCoords) {
      const off = BLOCK / 2 - SIDEWALK / 2;
      strips.push({ x: bx, z: bz + off, rot: 0, len: BLOCK });
      strips.push({ x: bx, z: bz - off, rot: 0, len: BLOCK });
      strips.push({ x: bx + off, z: bz, rot: Math.PI / 2, len: BLOCK - 2 * SIDEWALK });
      strips.push({ x: bx - off, z: bz, rot: Math.PI / 2, len: BLOCK - 2 * SIDEWALK });
    }
  }
  const curbGeo = new THREE.BoxGeometry(1, 0.06, SIDEWALK).translate(0, 0.03, 0);
  const curbMat = new THREE.MeshStandardMaterial({ color: 0x7c8092, roughness: 0.95 });
  const curbs = new THREE.InstancedMesh(curbGeo, curbMat, strips.length);
  strips.forEach((s, i) => {
    tmpQuat.setFromAxisAngle(yAxis, s.rot);
    tmpMat.compose(tmpPos.set(s.x, 0, s.z), tmpQuat, tmpScale.set(s.len, 1, 1));
    curbs.setMatrixAt(i, tmpMat);
  });
  curbs.instanceMatrix.needsUpdate = true;
  city.addOverlay(curbs);

  // Central plaza: paving + glowing ring
  const plaza = new THREE.Mesh(
    new THREE.CircleGeometry(BLOCK / 2 - SIDEWALK, 48).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x5c6074, roughness: 0.9 }),
  );
  plaza.position.y = 0.03;
  city.addOverlay(plaza);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(PLAZA_CLEAR + 1.6, PLAZA_CLEAR + 1.9, 64).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x0a2030, emissive: 0x6fc3ff, emissiveIntensity: 0.45, roughness: 0.5 }),
  );
  ring.position.y = 0.04;
  city.addOverlay(ring);
}

/** Dark silhouette boxes outside the city for horizon depth */
function buildSkyline(city: CityBuilder): void {
  const rng = city.rng;
  const count = 110;
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const material = new THREE.MeshStandardMaterial({ color: 0x141827, roughness: 1, emissive: 0x0a0d18, emissiveIntensity: 1 });
  const mesh = new THREE.InstancedMesh(geo, material, count);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.06;
    const dist = city.half + 26 + rng() * 45;
    const w = 8 + rng() * 14;
    const d = 8 + rng() * 14;
    const h = 12 + rng() * rng() * 55;
    tmpQuat.setFromAxisAngle(yAxis, rng() * Math.PI);
    tmpMat.compose(tmpPos.set(Math.cos(a) * dist, 0, Math.sin(a) * dist), tmpQuat, tmpScale.set(w, h, d));
    mesh.setMatrixAt(i, tmpMat);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.name = 'skyline';
  city.addDecor(mesh);
}

// ---------------------------------------------------------------------------
// Prop placement
// ---------------------------------------------------------------------------

function populate(city: CityBuilder): void {
  const n = city.blocksPerAxis;
  const mid = (n - 1) / 2;

  // Determine block types
  const types: BlockType[][] = [];
  for (let i = 0; i < n; i++) {
    types.push([]);
    for (let j = 0; j < n; j++) {
      const ring = Math.max(Math.abs(i - mid), Math.abs(j - mid));
      let t: BlockType;
      if (ring === 0) t = 'plaza';
      else if (ring === 1) t = city.rng() < 0.75 ? 'downtown' : 'park';
      else {
        const r = city.rng();
        t = r < 0.42 ? 'residential' : r < 0.62 ? 'downtown' : r < 0.8 ? 'park' : 'parking';
      }
      types[i].push(t);
    }
  }

  // 1) Vehicles on the roads first – they claim the most space
  roadVehicles(city);

  // 2) Green belt in the border strip outside the outermost roads
  fillOuterBelt(city);

  // 3) Fill blocks
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const cx = city.blockCoords[i];
      const cz = city.blockCoords[j];
      const t = types[i][j];
      switch (t) {
        case 'plaza':
          fillPlaza(city);
          break;
        case 'residential':
          fillResidential(city, cx, cz);
          break;
        case 'downtown':
          fillDowntown(city, cx, cz);
          break;
        case 'park':
          fillPark(city, cx, cz);
          break;
        case 'parking':
          fillParking(city, cx, cz);
          break;
      }
      fillSidewalks(city, cx, cz, t);
    }
  }
}

function roadVehicles(city: CityBuilder): void {
  const count = city.irange(14, 18);
  for (let k = 0; k < count; k++) {
    const kind: PropKind = city.rng() < 0.5 ? 'bus' : 'truck';
    const road = city.roadCoords[Math.floor(city.rng() * city.roadCoords.length)];
    const along = -city.half + 12 + city.rng() * (city.size - 24);
    const lane = city.rng() < 0.5 ? -0.5 : 0.5;
    const flip = city.rng() < 0.5 ? Math.PI : 0;
    if (city.rng() < 0.5) city.place(kind, road + lane, along, flip);
    else city.place(kind, along, road + lane, Math.PI / 2 + flip);
  }
}

/** Trees/bushes/pedestrians in the border strip between the outermost road and the city edge */
function fillOuterBelt(city: CityBuilder): void {
  const ROAD = city.layout.road;
  const outerRoad = city.roadCoords[city.roadCoords.length - 1] + ROAD / 2;
  const beltMid = (outerRoad + city.half) / 2;
  const beltHalf = (city.half - outerRoad) / 2 - 0.6;
  if (beltHalf < 0.8) return;
  for (let t = -city.half + 3; t <= city.half - 3; t += 3.2) {
    for (const side of [-1, 1]) {
      for (const axis of ['x', 'z'] as const) {
        const r = city.rng();
        const kind: PropKind = r < 0.5 ? 'tree' : r < 0.8 ? 'bush' : r < 0.9 ? 'human' : 'lamp';
        const off = side * (beltMid + (city.rng() * 2 - 1) * beltHalf);
        const along = t + (city.rng() - 0.5) * 2;
        if (axis === 'x') city.place(kind, along, off);
        else city.place(kind, off, along);
      }
    }
  }
}

function fillPlaza(city: CityBuilder): void {
  const PLAZA_CLEAR = city.layout.plazaClear;
  const r1 = PLAZA_CLEAR + 2.8;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
    city.place('lamp', Math.cos(a) * r1, Math.sin(a) * r1);
  }
  const r2 = PLAZA_CLEAR + 1.0;
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    // Bench faces the center (backrest local -z → outward)
    city.place('bench', Math.cos(a) * r2, Math.sin(a) * r2, -a - Math.PI / 2);
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      city.place('tree', sx * 8.6, sz * 8.6);
      city.place('bush', sx * 6.5, sz * 8.9);
    }
  }
  for (let k = 0; k < 6; k++) {
    const a = city.rng() * Math.PI * 2;
    const r = PLAZA_CLEAR + 0.6 + city.rng() * 2.2;
    city.place('human', Math.cos(a) * r, Math.sin(a) * r);
  }
  city.place('trash', 9.6, 0.8);
  city.place('trash', -9.6, -0.8);
}

function fillResidential(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  const q = 4.75;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // Front door toward the nearest road
      const rot = city.rng() < 0.5 ? (sz > 0 ? 0 : Math.PI) : sx > 0 ? Math.PI / 2 : -Math.PI / 2;
      city.place('house', cx + sx * q, cz + sz * q, rot);
    }
  }
  city.scatter('tree', cx, cz, city.irange(6, 9), INTERIOR);
  city.scatter('bush', cx, cz, city.irange(6, 9), INTERIOR);
  city.scatter('bench', cx, cz, city.irange(1, 3), INTERIOR - 0.5);
  city.scatter('human', cx, cz, city.irange(3, 5), INTERIOR);
  city.scatter('trash', cx, cz, city.irange(1, 2), INTERIOR);
}

function fillDowntown(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  const pattern = city.rng();
  const q = 4.75;
  const quadrants: [number, number][] = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];
  if (pattern < 0.35) {
    // One large tower in the block center
    city.place('tower', cx, cz, 0, { footprint: 10, storeys: city.irange(10, 14) });
    for (const [sx, sz] of quadrants) {
      city.place('tree', cx + sx * 8.3, cz + sz * 8.3);
    }
  } else if (pattern < 0.7) {
    // 2×2 buildings
    for (const [sx, sz] of quadrants) {
      const fp = city.rng() < 0.5 ? 6 : 8;
      const rot = sz > 0 ? 0 : Math.PI;
      city.place('building', cx + sx * q, cz + sz * q, rot, { footprint: fp, storeys: city.irange(2, 5) });
    }
  } else {
    // Tower in one quadrant, buildings in the others
    const towerIdx = city.irange(0, 3);
    quadrants.forEach(([sx, sz], idx) => {
      const rot = sz > 0 ? 0 : Math.PI;
      if (idx === towerIdx) {
        city.place('tower', cx + sx * q, cz + sz * q, rot, { footprint: 8, storeys: city.irange(8, 11) });
      } else {
        city.place('building', cx + sx * q, cz + sz * q, rot, { footprint: city.rng() < 0.6 ? 6 : 8, storeys: city.irange(2, 5) });
      }
    });
  }
  city.scatter('human', cx, cz, city.irange(4, 7), INTERIOR);
  city.scatter('trash', cx, cz, city.irange(1, 2), INTERIOR);
  city.scatter('bush', cx, cz, city.irange(2, 4), INTERIOR);
  city.scatter('tree', cx, cz, city.irange(1, 3), INTERIOR);
}

function fillPark(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  // Lamps and benches first (fixed axes), then greenery around them
  for (const [sx, sz] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const) {
    city.place('lamp', cx + sx * 4.5, cz + sz * 4.5);
  }
  city.scatter('bench', cx, cz, city.irange(3, 5), INTERIOR - 1);
  city.scatter('tree', cx, cz, city.irange(16, 20), INTERIOR);
  city.scatter('bush', cx, cz, city.irange(12, 16), INTERIOR);
  city.scatter('human', cx, cz, city.irange(6, 9), INTERIOR);
  city.scatter('trash', cx, cz, city.irange(1, 2), INTERIOR);
}

function fillParking(city: CityBuilder, cx: number, cz: number): void {
  const INTERIOR = city.layout.interior;
  // One or two trucks crosswise in the middle row
  const trucks = city.irange(0, 2);
  for (let k = 0; k < trucks; k++) {
    city.place('truck', cx + (city.rng() * 2 - 1) * 5, cz + (city.rng() - 0.5) * 2, Math.PI / 2 + (city.rng() < 0.5 ? Math.PI : 0));
  }
  for (const rowZ of [-6.2, 0, 6.2]) {
    for (let slot = -3; slot <= 3; slot++) {
      if (city.rng() > 0.74) continue;
      const x = cx + slot * 2.55;
      const flip = city.rng() < 0.5 ? Math.PI : 0;
      city.place('car', x, cz + rowZ, flip);
    }
  }
  for (const [sx, sz] of [
    [-1, -1],
    [1, 1],
  ] as const) {
    city.place('lamp', cx + sx * 8.6, cz + sz * 8.6);
  }
  city.scatter('human', cx, cz, city.irange(2, 4), INTERIOR);
  city.place('trash', cx - 8.6, cz + 8.6);
}

/** Sidewalk furniture around a block + parked cars at the curb */
function fillSidewalks(city: CityBuilder, cx: number, cz: number, type: BlockType): void {
  const { block: BLOCK, sidewalk: SIDEWALK } = city.layout;
  const walk = BLOCK / 2 - SIDEWALK / 2; // 10.25
  const curb = BLOCK / 2 + 1.0; // Cars: center 1.0 units beyond the curb edge
  const sides: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const [sx, sz] of sides) {
    const alongX = sx === 0; // Side runs along X (z fixed)
    const at = (t: number, off: number): [number, number] =>
      alongX ? [cx + t, cz + sz * off] : [cx + sx * off, cz + t];

    // Lamps
    for (const t of [-6.5, 6.5]) {
      const [x, z] = at(t, walk);
      city.place('lamp', x, z);
    }
    // Corner: hydrant / mailbox / trash can
    if (city.rng() < 0.85) {
      const [x, z] = at(alongX ? sz * 9.6 : sx * 9.6, walk);
      const r = city.rng();
      city.place(r < 0.4 ? 'hydrant' : r < 0.75 ? 'mailbox' : 'trash', x, z, alongX ? 0 : Math.PI / 2);
    }
    // Street tree in the middle for residential/park blocks
    if ((type === 'residential' || type === 'park') && city.rng() < 0.6) {
      const [x, z] = at(0, walk);
      city.place('tree', x, z);
    }
    // Bushes along the sidewalk
    const bushes = city.irange(0, 2);
    for (let k = 0; k < bushes; k++) {
      const [x, z] = at((city.rng() * 2 - 1) * 8.5, walk);
      city.place('bush', x, z);
    }
    // Pedestrians
    const humans = city.irange(2, 5);
    for (let k = 0; k < humans; k++) {
      const [x, z] = at((city.rng() * 2 - 1) * 9, walk + (city.rng() - 0.5) * 0.6);
      city.place('human', x, z);
    }
    // Parked cars at the curb
    for (let t = -8.2; t <= 8.3; t += 5.4) {
      if (city.rng() > 0.68) continue;
      const [x, z] = at(t, curb);
      const flip = city.rng() < 0.5 ? Math.PI : 0;
      city.place('car', x, z, (alongX ? Math.PI / 2 : 0) + flip);
    }
  }
}

/**
 * Brings the streets to life: pedestrians crossing the road, trash, hydrants and
 * bollards on road and sidewalk. This is the "starter food" for small holes.
 */
function fillStreets(city: CityBuilder): void {
  const { road: ROAD, sidewalk: SIDEWALK } = city.layout;
  const span = city.size - 12;
  const humans = 320;
  const small = 90;
  for (let i = 0; i < humans + small; i++) {
    const kind: PropKind =
      i < humans ? 'human' : city.rng() < 0.5 ? 'trash' : city.rng() < 0.5 ? 'hydrant' : 'mailbox';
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
// Theme
// ---------------------------------------------------------------------------

export const METRO_CITY: MapTheme = {
  id: 'metro-city',
  name: 'Metro City',
  tagline: 'Neon night, glass towers and rush-hour traffic.',
  swatch: [0x1b2a6b, 0x7c3aed],

  sky: 0x0b0f1a,
  fogNear: 60,
  fogFar: 220,
  ground: 0x353a48,
  groundPatternStyle: 'asphalt',
  road: ROAD_COLOR,
  holeInner: 0x050508,

  hemi: { sky: 0x7f8fd0, ground: 0x2a2733, intensity: 0.95 },
  sun: { color: 0xffdcb8, intensity: 2.1, position: [40, 70, 30] },
  fill: { color: 0x5e6cc8, intensity: 0.35, position: [-50, 40, -30] },
  toneMappingExposure: 1.05,
  bloomStrength: 0.35,

  menuFocus: [0, 0],

  buildRoads,
  buildSkyline,
  populate,
  fillStreets,
};

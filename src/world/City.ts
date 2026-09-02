/**
 * Procedural grid city + spatial hash – theme-driven.
 *
 * Layout: blocks of 22 units, roads 6 units wide. The center block is an open
 * plaza (spawn). What fills the blocks, roads and horizon is decided by the
 * MapTheme (see maps/): City only owns the shared machinery – the grid, the
 * spatial hash, footprint overlap tests, place/scatter, spawn search, lighting
 * from theme values and the shadow camera.
 *
 * Overlaps are avoided during generation via oriented footprint rectangles (SAT);
 * at runtime the spatial hash (cell size 8) serves fast proximity queries.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { ICity } from '../core/contracts';
import type { Prop, PropKind } from '../core/types';
import { createProp, type PropHint } from './Props';
import type { CityBuilder, CityLayout, MapTheme, ThemeExtras } from './maps/MapTheme';
import { METRO_CITY } from './maps/metroCity';

const BLOCK = 22;
const ROAD = 6;
const SIDEWALK = 1.5;
const CELL = 8;
/** Interior of a block (half edge length) where objects may be placed */
const INTERIOR = BLOCK / 2 - SIDEWALK - 0.5;
/** Circle around the origin that stays completely clear (player spawn) */
const PLAZA_CLEAR = 7;
/** Safety margin between footprints during placement */
const PLACE_MARGIN = 0.3;
/** Largest prop radius (tower 10×10 → ~7.1); determines the search range in the hash */
const MAX_PROP_RADIUS = 7.5;

export const CITY_LAYOUT: CityLayout = Object.freeze({
  block: BLOCK,
  road: ROAD,
  sidewalk: SIDEWALK,
  interior: INTERIOR,
  plazaClear: PLAZA_CLEAR,
});

/** Oriented rectangle (generation only) */
interface Footprint {
  x: number;
  z: number;
  hx: number;
  hz: number;
  rot: number;
}

/** mulberry32 – small, fast, deterministic PRNG */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Separating-axis test for two oriented rectangles in the XZ plane */
function obbOverlap(a: Footprint, b: Footprint, margin: number): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const ca = Math.cos(a.rot);
  const sa = Math.sin(a.rot);
  const cb = Math.cos(b.rot);
  const sb = Math.sin(b.rot);
  // Axes: (local +x) and (local +z) of both rectangles
  const axes: readonly [number, number][] = [
    [ca, -sa],
    [sa, ca],
    [cb, -sb],
    [sb, cb],
  ];
  for (const [nx, nz] of axes) {
    const ra = a.hx * Math.abs(ca * nx - sa * nz) + a.hz * Math.abs(sa * nx + ca * nz);
    const rb = b.hx * Math.abs(cb * nx - sb * nz) + b.hz * Math.abs(sb * nx + cb * nz);
    if (Math.abs(dx * nx + dz * nz) > ra + rb + margin) return false;
  }
  return true;
}

const tmpPos = new THREE.Vector3();

export class City implements ICity, CityBuilder {
  readonly props: Prop[] = [];
  readonly root = new THREE.Group();
  readonly ground: THREE.Mesh;
  readonly half: number;
  readonly size: number;
  readonly layout = CITY_LAYOUT;
  readonly theme: MapTheme;

  /** Roads, sidewalks, markings – flat meshes just above the ground (y ≈ 0.02–0.05) */
  readonly overlays: THREE.Mesh[] = [];
  /** Key light with shadows */
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly fill: THREE.DirectionalLight;
  /** Number of blocks per axis (odd, center = plaza) */
  readonly blocksPerAxis: number;
  /** Road center lines (applies to both X and Z direction) */
  readonly roadCoords: number[] = [];
  readonly blockCoords: number[] = [];
  readonly rng: () => number;

  private readonly cells = new Map<number, Prop[]>();
  private readonly footprints: Footprint[] = [];
  private readonly blockers: Footprint[] = [];
  private readonly scratch: Prop[] = [];
  private readonly sunOffset = new THREE.Vector3();
  private readonly extras: ThemeExtras | null;
  private nextId = 1;

  constructor(scene: THREE.Scene, seed = 1337, theme: MapTheme = METRO_CITY) {
    this.theme = theme;
    this.rng = mulberry32(seed);
    this.size = CONFIG.citySize;
    this.half = CONFIG.citySize / 2;

    const pitch = BLOCK + ROAD;
    let n = Math.floor((CONFIG.citySize - ROAD) / pitch);
    if (n % 2 === 0) n -= 1;
    n = Math.max(1, n);
    this.blocksPerAxis = n;
    for (let i = 0; i < n; i++) this.blockCoords.push((i - (n - 1) / 2) * pitch);
    this.roadCoords.push(this.blockCoords[0] - pitch / 2);
    for (const c of this.blockCoords) this.roadCoords.push(c + pitch / 2);

    // Ground
    const groundSize = CONFIG.citySize + 40;
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(groundSize, groundSize),
      new THREE.MeshStandardMaterial({ color: theme.ground, roughness: 1, metalness: 0 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.name = 'ground';
    scene.add(this.ground);

    // Atmosphere
    scene.background = new THREE.Color(theme.sky);
    scene.fog = new THREE.Fog(theme.sky, theme.fogNear, theme.fogFar);

    // Lighting
    this.hemi = new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity);
    scene.add(this.hemi);
    this.sunOffset.set(theme.sun.position[0], theme.sun.position[1], theme.sun.position[2]);
    this.sun = new THREE.DirectionalLight(theme.sun.color, theme.sun.intensity);
    this.sun.position.copy(this.sunOffset);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -60;
    sc.right = 60;
    sc.top = 60;
    sc.bottom = -60;
    sc.near = 5;
    sc.far = 220;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.fill = new THREE.DirectionalLight(theme.fill.color, theme.fill.intensity);
    this.fill.position.set(theme.fill.position[0], theme.fill.position[1], theme.fill.position[2]);
    scene.add(this.fill);

    this.root.name = 'city';
    scene.add(this.root);

    // Content – delegated to the theme (order matters for seed reproducibility)
    theme.buildRoads(this);
    theme.buildSkyline(this);
    theme.populate(this);
    theme.fillStreets(this);
    this.extras = theme.extras ? theme.extras(this, scene) ?? null : null;
  }

  // -------------------------------------------------------------------------
  // ICity
  // -------------------------------------------------------------------------

  queryNear(position: THREE.Vector3, radius: number, out: Prop[] = []): Prop[] {
    out.length = 0;
    const reach = radius + MAX_PROP_RADIUS;
    const minCx = Math.floor((position.x - reach) / CELL);
    const maxCx = Math.floor((position.x + reach) / CELL);
    const minCz = Math.floor((position.z - reach) / CELL);
    const maxCz = Math.floor((position.z + reach) / CELL);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.cells.get(City.cellIndex(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const p = bucket[i];
          if (p.state === 'swallowed') continue;
          const dx = p.mesh.position.x - position.x;
          const dz = p.mesh.position.z - position.z;
          const r = radius + p.radius;
          if (dx * dx + dz * dz <= r * r) out.push(p);
        }
      }
    }
    return out;
  }

  removeProp(prop: Prop): void {
    this.unhash(prop);
    prop.state = 'swallowed';
    prop.fallingInto = null;
    if (prop.mesh.parent) prop.mesh.parent.remove(prop.mesh);
  }

  updateProp(prop: Prop): void {
    if (prop.state === 'swallowed') return;
    const cx = Math.floor(prop.mesh.position.x / CELL);
    const cz = Math.floor(prop.mesh.position.z / CELL);
    const key = `${cx},${cz}`;
    if (key === prop.cellKey) return;
    this.unhash(prop);
    this.hash(prop, cx, cz);
  }

  findSpawnPoint(minClearRadius: number, avoid?: readonly THREE.Vector3[], avoidDistance = 18): THREE.Vector3 {
    const rng = this.rng;
    let best: THREE.Vector3 | null = null;
    let bestScore = -Infinity;
    for (let attempt = 0; attempt < 160; attempt++) {
      let x: number;
      let z: number;
      if (attempt % 3 === 0) {
        // On the central plaza
        const a = rng() * Math.PI * 2;
        const r = rng() * (PLAZA_CLEAR - 1);
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
      } else {
        // On a road
        const road = this.roadCoords[Math.floor(rng() * this.roadCoords.length)];
        const along = -this.half + 8 + rng() * (CONFIG.citySize - 16);
        const lane = (rng() - 0.5) * (ROAD - 3);
        if (rng() < 0.5) {
          x = road + lane;
          z = along;
        } else {
          x = along;
          z = road + lane;
        }
      }
      tmpPos.set(x, 0, z);
      // Blocked only if a prop is actually in the way. Large buildings have
      // bounding circles that reach far into the roads – their boxes do not.
      let blocked = false;
      const near = this.queryNear(tmpPos, minClearRadius, this.scratch);
      for (let i = 0; i < near.length; i++) {
        const prop = near[i];
        const dx = prop.mesh.position.x - x;
        const dz = prop.mesh.position.z - z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        const effective = prop.radius > 4 ? prop.radius * 0.7 : prop.radius;
        if (dist < minClearRadius + effective) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      // Maximize distance to already placed holes
      let minHole = Infinity;
      if (avoid) {
        for (let i = 0; i < avoid.length; i++) {
          const d = Math.hypot(avoid[i].x - x, avoid[i].z - z);
          if (d < minHole) minHole = d;
        }
      }
      if (minHole >= avoidDistance) return new THREE.Vector3(x, 0, z);
      if (minHole > bestScore) {
        bestScore = minHole;
        best = new THREE.Vector3(x, 0, z);
      }
    }
    return best ?? new THREE.Vector3(0, 0, 0);
  }

  // -------------------------------------------------------------------------
  // Extras
  // -------------------------------------------------------------------------

  /** Track the shadow camera to the player (move light + target) */
  updateShadowTarget(pos: THREE.Vector3): void {
    this.sun.position.set(pos.x + this.sunOffset.x, this.sunOffset.y, pos.z + this.sunOffset.z);
    this.sun.target.position.set(pos.x, 0, pos.z);
    this.sun.target.updateMatrixWorld();
  }

  /** Advance animated theme scenery (ocean waves …) */
  update(dt: number): void {
    this.extras?.update?.(dt);
  }

  /** Number of props not yet swallowed */
  get aliveCount(): number {
    let n = 0;
    for (const p of this.props) if (p.state !== 'swallowed') n++;
    return n;
  }

  // -------------------------------------------------------------------------
  // Spatial Hash
  // -------------------------------------------------------------------------

  private static cellIndex(cx: number, cz: number): number {
    return (cx + 2048) * 4096 + (cz + 2048);
  }

  private hash(prop: Prop, cx: number, cz: number): void {
    const idx = City.cellIndex(cx, cz);
    let bucket = this.cells.get(idx);
    if (!bucket) {
      bucket = [];
      this.cells.set(idx, bucket);
    }
    bucket.push(prop);
    prop.cellKey = `${cx},${cz}`;
  }

  private unhash(prop: Prop): void {
    if (!prop.cellKey) return;
    const comma = prop.cellKey.indexOf(',');
    const cx = parseInt(prop.cellKey.slice(0, comma), 10);
    const cz = parseInt(prop.cellKey.slice(comma + 1), 10);
    const bucket = this.cells.get(City.cellIndex(cx, cz));
    if (bucket) {
      const i = bucket.indexOf(prop);
      if (i >= 0) {
        bucket[i] = bucket[bucket.length - 1];
        bucket.pop();
      }
    }
    prop.cellKey = '';
  }

  // -------------------------------------------------------------------------
  // CityBuilder – used by the theme hooks
  // -------------------------------------------------------------------------

  addOverlay(mesh: THREE.Mesh): void {
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.overlays.push(mesh);
    this.root.add(mesh);
  }

  addDecor(object: THREE.Object3D): void {
    this.root.add(object);
  }

  addBlocker(x: number, z: number, hx: number, hz: number): void {
    this.blockers.push({ x, z, hx, hz, rot: 0 });
  }

  /** Checks whether a footprint collides with already placed props, blockers or the clear plaza center */
  private overlaps(fp: Footprint): boolean {
    const reach = Math.hypot(fp.hx, fp.hz);
    if (Math.hypot(fp.x, fp.z) < PLAZA_CLEAR + reach) return true;
    for (const b of this.blockers) if (obbOverlap(fp, b, PLACE_MARGIN)) return true;
    const r = reach + MAX_PROP_RADIUS + PLACE_MARGIN;
    const minCx = Math.floor((fp.x - r) / CELL);
    const maxCx = Math.floor((fp.x + r) / CELL);
    const minCz = Math.floor((fp.z - r) / CELL);
    const maxCz = Math.floor((fp.z + r) / CELL);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.cells.get(City.cellIndex(cx, cz));
        if (!bucket) continue;
        for (const p of bucket) {
          const other = this.footprints[p.id - 1];
          if (other && obbOverlap(fp, other, PLACE_MARGIN)) return true;
        }
      }
    }
    return false;
  }

  /**
   * Creates a prop at (x, z) with rotation rotY. Returns null if the spot is occupied
   * or lies outside the city.
   */
  place(kind: PropKind, x: number, z: number, rotY = 0, hint?: PropHint): Prop | null {
    if (Math.abs(x) > this.half - 1 || Math.abs(z) > this.half - 1) return null;
    const b = createProp(kind, this.rng, hint);
    b.mesh.rotation.y += rotY;
    const fp: Footprint = { x, z, hx: b.halfExtents.x, hz: b.halfExtents.z, rot: b.mesh.rotation.y };
    if (this.overlaps(fp)) return null;

    b.mesh.position.set(x, 0, z);
    const prop: Prop = {
      id: this.nextId++,
      kind,
      mesh: b.mesh,
      radius: b.radius,
      height: b.height,
      mass: b.mass,
      state: 'idle',
      fallingInto: null,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
      cellKey: '',
    };
    this.footprints[prop.id - 1] = fp;
    this.props.push(prop);
    this.root.add(b.mesh);
    this.hash(prop, Math.floor(x / CELL), Math.floor(z / CELL));
    return prop;
  }

  /** Scatters `count` props randomly in a square around (cx, cz); several attempts per prop */
  scatter(kind: PropKind, cx: number, cz: number, count: number, range: number, randomRot = true): number {
    let placed = 0;
    for (let i = 0; i < count; i++) {
      for (let t = 0; t < 8; t++) {
        const x = cx + (this.rng() * 2 - 1) * range;
        const z = cz + (this.rng() * 2 - 1) * range;
        if (this.place(kind, x, z, randomRot ? this.rng() * Math.PI * 2 : 0)) {
          placed++;
          break;
        }
      }
    }
    return placed;
  }

  irange(min: number, max: number): number {
    return min + Math.floor(this.rng() * (max - min + 1));
  }
}

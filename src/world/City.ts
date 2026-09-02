/**
 * Prozedurale Raster-Stadt + Spatial Hash.
 *
 * Aufbau: Blöcke à 22 Einheiten, Straßen 6 Einheiten breit. Der mittlere Block ist ein
 * freier Platz (Spawn). Jeder andere Block bekommt einen Typ (Wohngebiet, Innenstadt,
 * Park, Parkplatz) und wird passend befüllt. Entlang der Straßen stehen Laternen,
 * geparkte Autos, Hydranten, Briefkästen und Passanten; auf den Straßen ein paar Busse/LKW.
 *
 * Überlappungen werden bei der Generierung über orientierte Fußabdruck-Rechtecke (SAT)
 * vermieden; zur Laufzeit dient der Spatial Hash (Zellgröße 8) für schnelle Umkreisabfragen.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { ICity } from '../core/contracts';
import type { Prop, PropKind } from '../core/types';
import { createProp, type PropHint } from './Props';

const BLOCK = 22;
const ROAD = 6;
const SIDEWALK = 1.5;
const CELL = 8;
/** Innenbereich eines Blocks (halbe Kantenlänge), in dem Objekte stehen dürfen */
const INTERIOR = BLOCK / 2 - SIDEWALK - 0.5;
/** Kreis um den Ursprung, der komplett frei bleibt (Spieler-Spawn) */
const PLAZA_CLEAR = 7;
/** Sicherheitsabstand zwischen Fußabdrücken bei der Platzierung */
const PLACE_MARGIN = 0.3;
/** Größter Prop-Radius (Turm 10×10 → ~7.1); bestimmt den Suchbereich im Hash */
const MAX_PROP_RADIUS = 7.5;

type BlockType = 'residential' | 'downtown' | 'park' | 'parking' | 'plaza';

/** Orientiertes Rechteck (nur für die Generierung) */
interface Footprint {
  x: number;
  z: number;
  hx: number;
  hz: number;
  rot: number;
}

/** mulberry32 – kleiner, schneller, deterministischer PRNG */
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

/** Separating-Axis-Test für zwei orientierte Rechtecke in der XZ-Ebene */
function obbOverlap(a: Footprint, b: Footprint, margin: number): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const ca = Math.cos(a.rot);
  const sa = Math.sin(a.rot);
  const cb = Math.cos(b.rot);
  const sb = Math.sin(b.rot);
  // Achsen: (lokal +x) und (lokal +z) beider Rechtecke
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

const tmpMat = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const yAxis = new THREE.Vector3(0, 1, 0);

export class City implements ICity {
  readonly props: Prop[] = [];
  readonly root = new THREE.Group();
  readonly ground: THREE.Mesh;
  readonly half: number;

  /** Straßen, Bürgersteige, Markierungen – flache Meshes knapp über dem Boden (y ≈ 0.02–0.05) */
  readonly overlays: THREE.Mesh[] = [];
  /** Warmes Hauptlicht mit Schatten */
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  /** Anzahl Blöcke pro Achse (ungerade, Mitte = Platz) */
  readonly blocksPerAxis: number;

  private readonly rng: () => number;
  private readonly cells = new Map<number, Prop[]>();
  private readonly footprints: Footprint[] = [];
  private readonly scratch: Prop[] = [];
  private readonly sunOffset = new THREE.Vector3(40, 70, 30);
  private nextId = 1;
  /** Mittellinien der Straßen (gilt für X- wie Z-Richtung) */
  private readonly roadCoords: number[] = [];
  private readonly blockCoords: number[] = [];

  constructor(scene: THREE.Scene, seed = 1337) {
    this.rng = mulberry32(seed);
    this.half = CONFIG.citySize / 2;

    const pitch = BLOCK + ROAD;
    let n = Math.floor((CONFIG.citySize - ROAD) / pitch);
    if (n % 2 === 0) n -= 1;
    n = Math.max(1, n);
    this.blocksPerAxis = n;
    for (let i = 0; i < n; i++) this.blockCoords.push((i - (n - 1) / 2) * pitch);
    this.roadCoords.push(this.blockCoords[0] - pitch / 2);
    for (const c of this.blockCoords) this.roadCoords.push(c + pitch / 2);

    // Boden
    const groundSize = CONFIG.citySize + 40;
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(groundSize, groundSize),
      new THREE.MeshStandardMaterial({ color: CONFIG.colors.ground, roughness: 1, metalness: 0 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.name = 'ground';
    scene.add(this.ground);

    // Atmosphäre
    scene.background = new THREE.Color(CONFIG.colors.sky);
    scene.fog = new THREE.Fog(CONFIG.colors.sky, CONFIG.colors.fogNear, CONFIG.colors.fogFar);

    // Licht
    this.hemi = new THREE.HemisphereLight(0x7f8fd0, 0x2a2733, 0.95);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffdcb8, 2.1);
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
    const fill = new THREE.DirectionalLight(0x5e6cc8, 0.35);
    fill.position.set(-50, 40, -30);
    scene.add(fill);

    this.root.name = 'city';
    scene.add(this.root);

    this.buildRoads();
    this.buildSkyline();
    this.populate();
    this.fillStreets();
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
        // Auf dem zentralen Platz
        const a = rng() * Math.PI * 2;
        const r = rng() * (PLAZA_CLEAR - 1);
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
      } else {
        // Auf einer Straße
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
      // Blockiert nur, wenn ein Prop wirklich im Weg steht. Große Gebäude haben
      // Bounding-Kreise, die weit in die Straßen ragen – deren Boxen tun das nicht.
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
      // Abstand zu bereits platzierten Löchern maximieren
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

  /** Schattenkamera dem Spieler nachführen (Licht + Ziel verschieben) */
  updateShadowTarget(pos: THREE.Vector3): void {
    this.sun.position.set(pos.x + this.sunOffset.x, this.sunOffset.y, pos.z + this.sunOffset.z);
    this.sun.target.position.set(pos.x, 0, pos.z);
    this.sun.target.updateMatrixWorld();
  }

  /** Anzahl noch nicht verschluckter Props */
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
  // Straßen, Bürgersteige, Platz, Skyline
  // -------------------------------------------------------------------------

  private addOverlay(mesh: THREE.Mesh): void {
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.overlays.push(mesh);
    this.root.add(mesh);
  }

  private buildRoads(): void {
    const size = CONFIG.citySize;
    const roadMat = new THREE.MeshStandardMaterial({ color: CONFIG.colors.road, roughness: 0.95 });
    const alongZ = new THREE.PlaneGeometry(ROAD, size).rotateX(-Math.PI / 2);
    const alongX = new THREE.PlaneGeometry(size, ROAD).rotateX(-Math.PI / 2);
    for (const c of this.roadCoords) {
      const rz = new THREE.Mesh(alongZ, roadMat);
      rz.position.set(c, 0.02, 0);
      this.addOverlay(rz);
      const rx = new THREE.Mesh(alongX, roadMat);
      rx.position.set(0, 0.021, c);
      this.addOverlay(rx);
    }

    // Mittelstreifen (gestrichelt) – eine InstancedMesh
    const dashPositions: { x: number; z: number; rot: number }[] = [];
    const isNearCrossing = (t: number): boolean => this.roadCoords.some((r) => Math.abs(t - r) < ROAD / 2 + 1.2);
    for (const c of this.roadCoords) {
      for (let t = -this.half + 2; t <= this.half - 2; t += 4) {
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
    this.addOverlay(dashes);

    // Bürgersteige: vier Streifen pro Block
    const strips: { x: number; z: number; rot: number; len: number }[] = [];
    for (const bx of this.blockCoords) {
      for (const bz of this.blockCoords) {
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
    this.addOverlay(curbs);

    // Zentraler Platz: Pflaster + leuchtender Ring
    const plaza = new THREE.Mesh(
      new THREE.CircleGeometry(BLOCK / 2 - SIDEWALK, 48).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x5c6074, roughness: 0.9 }),
    );
    plaza.position.y = 0.03;
    this.addOverlay(plaza);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(PLAZA_CLEAR + 1.6, PLAZA_CLEAR + 1.9, 64).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x0a2030, emissive: 0x6fc3ff, emissiveIntensity: 0.45, roughness: 0.5 }),
    );
    ring.position.y = 0.04;
    this.addOverlay(ring);
  }

  /** Dunkle Silhouetten-Quader außerhalb der Stadt für Horizont-Tiefe */
  private buildSkyline(): void {
    const rng = this.rng;
    const count = 110;
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const material = new THREE.MeshStandardMaterial({ color: 0x141827, roughness: 1, emissive: 0x0a0d18, emissiveIntensity: 1 });
    const mesh = new THREE.InstancedMesh(geo, material, count);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.06;
      const dist = this.half + 26 + rng() * 45;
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
    this.root.add(mesh);
  }

  // -------------------------------------------------------------------------
  // Prop-Platzierung
  // -------------------------------------------------------------------------

  /** Prüft, ob ein Fußabdruck mit bereits platzierten Props oder der freien Platzmitte kollidiert */
  private overlaps(fp: Footprint): boolean {
    const reach = Math.hypot(fp.hx, fp.hz);
    if (Math.hypot(fp.x, fp.z) < PLAZA_CLEAR + reach) return true;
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
   * Erzeugt ein Prop an (x, z) mit Drehung rotY. Liefert null, wenn die Stelle belegt ist
   * oder außerhalb der Stadt liegt.
   */
  private place(kind: PropKind, x: number, z: number, rotY = 0, hint?: PropHint): Prop | null {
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

  /** Streut `count` Props zufällig in ein Quadrat um (cx, cz); je Prop mehrere Versuche */
  private scatter(kind: PropKind, cx: number, cz: number, count: number, range: number, randomRot = true): number {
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

  private irange(min: number, max: number): number {
    return min + Math.floor(this.rng() * (max - min + 1));
  }

  private populate(): void {
    const n = this.blocksPerAxis;
    const mid = (n - 1) / 2;

    // Blocktypen bestimmen
    const types: BlockType[][] = [];
    for (let i = 0; i < n; i++) {
      types.push([]);
      for (let j = 0; j < n; j++) {
        const ring = Math.max(Math.abs(i - mid), Math.abs(j - mid));
        let t: BlockType;
        if (ring === 0) t = 'plaza';
        else if (ring === 1) t = this.rng() < 0.75 ? 'downtown' : 'park';
        else {
          const r = this.rng();
          t = r < 0.42 ? 'residential' : r < 0.62 ? 'downtown' : r < 0.8 ? 'park' : 'parking';
        }
        types[i].push(t);
      }
    }

    // 1) Fahrzeuge auf den Straßen zuerst – sie beanspruchen den meisten Platz
    this.roadVehicles();

    // 2) Grüngürtel im Randstreifen außerhalb der äußersten Straßen
    this.fillOuterBelt();

    // 3) Blöcke füllen
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const cx = this.blockCoords[i];
        const cz = this.blockCoords[j];
        const t = types[i][j];
        switch (t) {
          case 'plaza':
            this.fillPlaza();
            break;
          case 'residential':
            this.fillResidential(cx, cz);
            break;
          case 'downtown':
            this.fillDowntown(cx, cz);
            break;
          case 'park':
            this.fillPark(cx, cz);
            break;
          case 'parking':
            this.fillParking(cx, cz);
            break;
        }
        this.fillSidewalks(cx, cz, t);
      }
    }
  }

  private roadVehicles(): void {
    const count = this.irange(14, 18);
    for (let k = 0; k < count; k++) {
      const kind: PropKind = this.rng() < 0.5 ? 'bus' : 'truck';
      const road = this.roadCoords[Math.floor(this.rng() * this.roadCoords.length)];
      const along = -this.half + 12 + this.rng() * (CONFIG.citySize - 24);
      const lane = this.rng() < 0.5 ? -0.5 : 0.5;
      const flip = this.rng() < 0.5 ? Math.PI : 0;
      if (this.rng() < 0.5) this.place(kind, road + lane, along, flip);
      else this.place(kind, along, road + lane, Math.PI / 2 + flip);
    }
  }

  /** Bäume/Büsche/Passanten im Randstreifen zwischen äußerster Straße und Stadtgrenze */
  private fillOuterBelt(): void {
    const outerRoad = this.roadCoords[this.roadCoords.length - 1] + ROAD / 2;
    const beltMid = (outerRoad + this.half) / 2;
    const beltHalf = (this.half - outerRoad) / 2 - 0.6;
    if (beltHalf < 0.8) return;
    for (let t = -this.half + 3; t <= this.half - 3; t += 3.2) {
      for (const side of [-1, 1]) {
        for (const axis of ['x', 'z'] as const) {
          const r = this.rng();
          const kind: PropKind = r < 0.5 ? 'tree' : r < 0.8 ? 'bush' : r < 0.9 ? 'human' : 'lamp';
          const off = side * (beltMid + (this.rng() * 2 - 1) * beltHalf);
          const along = t + (this.rng() - 0.5) * 2;
          if (axis === 'x') this.place(kind, along, off);
          else this.place(kind, off, along);
        }
      }
    }
  }

  private fillPlaza(): void {
    const r1 = PLAZA_CLEAR + 2.8;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      this.place('lamp', Math.cos(a) * r1, Math.sin(a) * r1);
    }
    const r2 = PLAZA_CLEAR + 1.0;
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2;
      // Bank blickt zur Mitte (Rückenlehne lokal -z → nach außen)
      this.place('bench', Math.cos(a) * r2, Math.sin(a) * r2, -a - Math.PI / 2);
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.place('tree', sx * 8.6, sz * 8.6);
        this.place('bush', sx * 6.5, sz * 8.9);
      }
    }
    for (let k = 0; k < 6; k++) {
      const a = this.rng() * Math.PI * 2;
      const r = PLAZA_CLEAR + 0.6 + this.rng() * 2.2;
      this.place('human', Math.cos(a) * r, Math.sin(a) * r);
    }
    this.place('trash', 9.6, 0.8);
    this.place('trash', -9.6, -0.8);
  }

  private fillResidential(cx: number, cz: number): void {
    const q = 4.75;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        // Haustür zur nächsten Straße
        const rot = this.rng() < 0.5 ? (sz > 0 ? 0 : Math.PI) : sx > 0 ? Math.PI / 2 : -Math.PI / 2;
        this.place('house', cx + sx * q, cz + sz * q, rot);
      }
    }
    this.scatter('tree', cx, cz, this.irange(6, 9), INTERIOR);
    this.scatter('bush', cx, cz, this.irange(6, 9), INTERIOR);
    this.scatter('bench', cx, cz, this.irange(1, 3), INTERIOR - 0.5);
    this.scatter('human', cx, cz, this.irange(3, 5), INTERIOR);
    this.scatter('trash', cx, cz, this.irange(1, 2), INTERIOR);
  }

  private fillDowntown(cx: number, cz: number): void {
    const pattern = this.rng();
    const q = 4.75;
    const quadrants: [number, number][] = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    if (pattern < 0.35) {
      // Ein großer Turm in der Blockmitte
      this.place('tower', cx, cz, 0, { footprint: 10, storeys: this.irange(10, 14) });
      for (const [sx, sz] of quadrants) {
        this.place('tree', cx + sx * 8.3, cz + sz * 8.3);
      }
    } else if (pattern < 0.7) {
      // 2×2 Gebäude
      for (const [sx, sz] of quadrants) {
        const fp = this.rng() < 0.5 ? 6 : 8;
        const rot = sz > 0 ? 0 : Math.PI;
        this.place('building', cx + sx * q, cz + sz * q, rot, { footprint: fp, storeys: this.irange(2, 5) });
      }
    } else {
      // Turm in einem Quadranten, Gebäude in den anderen
      const towerIdx = this.irange(0, 3);
      quadrants.forEach(([sx, sz], idx) => {
        const rot = sz > 0 ? 0 : Math.PI;
        if (idx === towerIdx) {
          this.place('tower', cx + sx * q, cz + sz * q, rot, { footprint: 8, storeys: this.irange(8, 11) });
        } else {
          this.place('building', cx + sx * q, cz + sz * q, rot, { footprint: this.rng() < 0.6 ? 6 : 8, storeys: this.irange(2, 5) });
        }
      });
    }
    this.scatter('human', cx, cz, this.irange(4, 7), INTERIOR);
    this.scatter('trash', cx, cz, this.irange(1, 2), INTERIOR);
    this.scatter('bush', cx, cz, this.irange(2, 4), INTERIOR);
    this.scatter('tree', cx, cz, this.irange(1, 3), INTERIOR);
  }

  private fillPark(cx: number, cz: number): void {
    // Laternen und Bänke zuerst (feste Achsen), dann Grün drumherum
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      this.place('lamp', cx + sx * 4.5, cz + sz * 4.5);
    }
    this.scatter('bench', cx, cz, this.irange(3, 5), INTERIOR - 1);
    this.scatter('tree', cx, cz, this.irange(16, 20), INTERIOR);
    this.scatter('bush', cx, cz, this.irange(12, 16), INTERIOR);
    this.scatter('human', cx, cz, this.irange(6, 9), INTERIOR);
    this.scatter('trash', cx, cz, this.irange(1, 2), INTERIOR);
  }

  private fillParking(cx: number, cz: number): void {
    // Ein bis zwei LKW quer in der mittleren Reihe
    const trucks = this.irange(0, 2);
    for (let k = 0; k < trucks; k++) {
      this.place('truck', cx + (this.rng() * 2 - 1) * 5, cz + (this.rng() - 0.5) * 2, Math.PI / 2 + (this.rng() < 0.5 ? Math.PI : 0));
    }
    for (const rowZ of [-6.2, 0, 6.2]) {
      for (let slot = -3; slot <= 3; slot++) {
        if (this.rng() > 0.74) continue;
        const x = cx + slot * 2.55;
        const flip = this.rng() < 0.5 ? Math.PI : 0;
        this.place('car', x, cz + rowZ, flip);
      }
    }
    for (const [sx, sz] of [
      [-1, -1],
      [1, 1],
    ] as const) {
      this.place('lamp', cx + sx * 8.6, cz + sz * 8.6);
    }
    this.scatter('human', cx, cz, this.irange(2, 4), INTERIOR);
    this.place('trash', cx - 8.6, cz + 8.6);
  }

  /** Bürgersteig-Möblierung rund um einen Block + geparkte Autos am Straßenrand */
  private fillSidewalks(cx: number, cz: number, type: BlockType): void {
    const walk = BLOCK / 2 - SIDEWALK / 2; // 10.25
    const curb = BLOCK / 2 + 1.0; // Autos: Mitte 1,0 Einheiten hinter der Bordsteinkante
    const sides: readonly [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [sx, sz] of sides) {
      const alongX = sx === 0; // Seite verläuft entlang X (z fest)
      const at = (t: number, off: number): [number, number] =>
        alongX ? [cx + t, cz + sz * off] : [cx + sx * off, cz + t];

      // Laternen
      for (const t of [-6.5, 6.5]) {
        const [x, z] = at(t, walk);
        this.place('lamp', x, z);
      }
      // Ecke: Hydrant / Briefkasten / Mülleimer
      if (this.rng() < 0.85) {
        const [x, z] = at(alongX ? sz * 9.6 : sx * 9.6, walk);
        const r = this.rng();
        this.place(r < 0.4 ? 'hydrant' : r < 0.75 ? 'mailbox' : 'trash', x, z, alongX ? 0 : Math.PI / 2);
      }
      // Straßenbaum in der Mitte bei Wohn-/Parkblöcken
      if ((type === 'residential' || type === 'park') && this.rng() < 0.6) {
        const [x, z] = at(0, walk);
        this.place('tree', x, z);
      }
      // Büsche am Gehweg
      const bushes = this.irange(0, 2);
      for (let k = 0; k < bushes; k++) {
        const [x, z] = at((this.rng() * 2 - 1) * 8.5, walk);
        this.place('bush', x, z);
      }
      // Passanten
      const humans = this.irange(2, 5);
      for (let k = 0; k < humans; k++) {
        const [x, z] = at((this.rng() * 2 - 1) * 9, walk + (this.rng() - 0.5) * 0.6);
        this.place('human', x, z);
      }
      // Geparkte Autos am Straßenrand
      for (let t = -8.2; t <= 8.3; t += 5.4) {
        if (this.rng() > 0.68) continue;
        const [x, z] = at(t, curb);
        const flip = this.rng() < 0.5 ? Math.PI : 0;
        this.place('car', x, z, (alongX ? Math.PI / 2 : 0) + flip);
      }
    }
  }

  /**
   * Belebt die Straßen: Passanten, die die Straße überqueren, Müll, Hydranten und
   * Poller auf Fahrbahn und Gehweg. Das ist das "Startfutter" für kleine Löcher.
   */
  private fillStreets(): void {
    const span = CONFIG.citySize - 12;
    const humans = 320;
    const small = 90;
    for (let i = 0; i < humans + small; i++) {
      const kind: PropKind =
        i < humans ? 'human' : this.rng() < 0.5 ? 'trash' : this.rng() < 0.5 ? 'hydrant' : 'mailbox';
      for (let t = 0; t < 6; t++) {
        const road = this.roadCoords[Math.floor(this.rng() * this.roadCoords.length)];
        const along = (this.rng() - 0.5) * span;
        const lane = (this.rng() - 0.5) * (ROAD + SIDEWALK * 2 - 0.6);
        const x = this.rng() < 0.5 ? road + lane : along;
        const z = x === along ? road + lane : along;
        if (this.place(kind, x, z, this.rng() * Math.PI * 2)) break;
      }
    }
  }
}

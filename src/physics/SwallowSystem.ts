/**
 * SwallowSystem – Fall-Physik, Verschlucken, Loch-Wachstum und Loch-vs-Loch.
 *
 * Hot-Path-Regel: keine Allokationen pro Frame. Alle Vektoren sind Modul-Temporaries,
 * Fall-Einträge werden aus einem Pool wiederverwendet.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { EventBus, HoleState, Prop } from '../core/types';
import type { ICity, ISwallowSystem } from '../core/contracts';

/** Interner Eintrag für ein fallendes Prop. */
interface FallingEntry {
  prop: Prop;
  /** Loch, in das gefallen wird (Referenz bleibt auch nach dessen Tod gültig). */
  hole: HoleState;
  /** Ursprüngliche Mesh-Skalierung, damit das Schrumpfen relativ dazu läuft. */
  baseScaleX: number;
  baseScaleY: number;
  baseScaleZ: number;
  /** Tiefe, ab der dieses Prop als verschluckt gilt (negativ). */
  swallowY: number;
}

/** Interner Eintrag für ein wackelndes (zu großes) Prop. */
interface WobbleEntry {
  prop: Prop;
  baseRotX: number;
  baseRotZ: number;
  time: number;
  amplitude: number;
  touched: boolean;
}

// Modul-Temporaries (keine Allokationen im Hot-Path)

/** Punkte, die der Wachstumskurve nach zu einem Radius gehören (Umkehrfunktion). */
export function scoreForRadius(radius: number): number {
  const d = Math.max(0, radius - CONFIG.holeStartRadius);
  return Math.pow(d / CONFIG.growthCoef, 1 / CONFIG.growthExponent);
}

/** Radius nach Aufnahme von `points` – inkrementell, damit Respawns korrekt bleiben. */
export function growRadius(radius: number, points: number): number {
  const s = scoreForRadius(radius) + points;
  return Math.min(CONFIG.holeMaxRadius, CONFIG.holeStartRadius + CONFIG.growthCoef * Math.pow(s, CONFIG.growthExponent));
}

const tmpNear: Prop[] = [];
const tmpOffset = new THREE.Vector3();
const tmpDir = new THREE.Vector3();

/** Sichtbare Höhe der Loch-Innenwand – Props müssen darunter verschwinden. */
const WALL_HEIGHT = 8;
/** Feder-Konstante für die horizontale Zentrierung fallender Props. */
const CENTER_SPRING = 30;
/** Horizontale Dämpfung. */
const CENTER_DAMPING = 6;
/** Zielskalierung am Grund („eingesaugt“). */
const BOTTOM_SCALE = 0.6;
/** Wackel-Amplitude in rad (~2°). */
const WOBBLE_AMPLITUDE = 0.035;
const WOBBLE_FREQ = 14;

export class SwallowSystem implements ISwallowSystem {
  private readonly falling: FallingEntry[] = [];
  private readonly fallingPool: FallingEntry[] = [];
  private readonly wobbling: WobbleEntry[] = [];
  private readonly wobblePool: WobbleEntry[] = [];
  /** Radius beim letzten `grow`-Event pro Loch-ID (Throttling). */
  private readonly lastGrowRadius = new Map<number, number>();

  update(dt: number, holes: HoleState[], city: ICity, bus: EventBus): void {
    if (dt <= 0) return;
    // Frame-Grenze: sehr große dt (Tab-Wechsel) würden Props durch den Boden schießen.
    const step = Math.min(dt, 1 / 20);

    this.detectFalls(holes, city);
    this.simulateFalling(step, city, bus);
    this.updateWobble(step);
    this.growHoles(step, holes, bus);
    this.holeVsHole(holes, bus);
  }

  /** Setzt alle internen Zustände zurück (neue Runde). Props/Meshes werden nicht angefasst. */
  reset(): void {
    for (const e of this.falling) this.fallingPool.push(e);
    this.falling.length = 0;
    for (const w of this.wobbling) {
      w.prop.mesh.rotation.x = w.baseRotX;
      w.prop.mesh.rotation.z = w.baseRotZ;
      this.wobblePool.push(w);
    }
    this.wobbling.length = 0;
    this.lastGrowRadius.clear();
  }

  /** Anzahl aktuell fallender Props (Debug/HUD). */
  get fallingCount(): number {
    return this.falling.length;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 1: Idle-Props gegen Löcher prüfen
  // ─────────────────────────────────────────────────────────────────────────
  private detectFalls(holes: HoleState[], city: ICity): void {
    for (let h = 0; h < holes.length; h++) {
      const hole = holes[h];
      if (!hole.alive) continue;
      const hr = hole.radius;

      tmpNear.length = 0;
      city.queryNear(hole.position, hr + 2, tmpNear);

      for (let i = 0; i < tmpNear.length; i++) {
        const prop = tmpNear[i];
        if (prop.state !== 'idle') continue;

        const dx = prop.mesh.position.x - hole.position.x;
        const dz = prop.mesh.position.z - hole.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);

        if (prop.radius <= hr * 1.02) {
          // Passt: fällt, sobald der Großteil der Grundfläche über dem Nichts hängt
          if (dist < hr + prop.radius * 0.25) {
            this.startFalling(prop, hole, dx, dz, dist);
          }
        } else if (prop.radius <= hr * 1.4 && dist < prop.radius) {
          // Knapp zu groß: leichtes Wackeln als Feedback („fast!“)
          this.touchWobble(prop);
        }
      }
    }
  }

  private startFalling(prop: Prop, hole: HoleState, dx: number, dz: number, dist: number): void {
    prop.state = 'falling';
    prop.fallingInto = hole.id;

    // Sanfter Sog Richtung Loch-Mitte, leichter Anfangs-Fall
    const pull = 1.5 + Math.random() * 1.0;
    if (dist > 1e-4) {
      prop.velocity.set((-dx / dist) * pull, -0.5, (-dz / dist) * pull);
    } else {
      prop.velocity.set(0, -0.5, 0);
    }
    // Zufälliges Taumeln – große Objekte drehen sich träger
    const tumble = 1.6 / (1 + prop.radius * 0.5);
    prop.angularVelocity.set(
      (Math.random() - 0.5) * 2 * tumble,
      (Math.random() - 0.5) * 1.2 * tumble,
      (Math.random() - 0.5) * 2 * tumble,
    );

    // Wackeln beenden, falls es gerade wackelte
    this.removeWobble(prop);

    const entry = this.fallingPool.pop() ?? ({} as FallingEntry);
    entry.prop = prop;
    entry.hole = hole;
    entry.baseScaleX = prop.mesh.scale.x;
    entry.baseScaleY = prop.mesh.scale.y;
    entry.baseScaleZ = prop.mesh.scale.z;
    // Tief genug, dass auch die Oberkante unter der sichtbaren Wand liegt
    entry.swallowY = Math.min(
      CONFIG.swallowDepth,
      -hole.radius * 2,
      -(WALL_HEIGHT + Math.min(prop.height, 30) * 0.35),
    );
    this.falling.push(entry);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 2: Fallende Props simulieren
  // ─────────────────────────────────────────────────────────────────────────
  private simulateFalling(dt: number, city: ICity, bus: EventBus): void {
    const g = CONFIG.gravity;

    for (let i = this.falling.length - 1; i >= 0; i--) {
      const entry = this.falling[i];
      const prop = entry.prop;
      const hole = entry.hole;
      const mesh = prop.mesh;
      const pos = mesh.position;
      const vel = prop.velocity;

      // Gravitation
      vel.y -= g * dt;

      // Horizontale Feder zur AKTUELLEN Loch-Position (Löcher bewegen sich!)
      tmpOffset.set(pos.x - hole.position.x, 0, pos.z - hole.position.z);
      vel.x += (-CENTER_SPRING * tmpOffset.x - CENTER_DAMPING * vel.x) * dt;
      vel.z += (-CENTER_SPRING * tmpOffset.z - CENTER_DAMPING * vel.z) * dt;

      // Integration
      pos.x += vel.x * dt;
      pos.y += vel.y * dt;
      pos.z += vel.z * dt;

      // Unter dem Boden: Offset auf den Loch-Innenraum klemmen, damit nichts durch den Rand ragt
      if (pos.y < 0) {
        const maxOff = Math.max(0, hole.radius - prop.radius * 0.5);
        tmpOffset.set(pos.x - hole.position.x, 0, pos.z - hole.position.z);
        const offLen = tmpOffset.length();
        if (offLen > maxOff) {
          const k = offLen > 1e-6 ? maxOff / offLen : 0;
          pos.x = hole.position.x + tmpOffset.x * k;
          pos.z = hole.position.z + tmpOffset.z * k;
          // Radialgeschwindigkeit nach außen kappen
          if (offLen > 1e-6) {
            tmpDir.copy(tmpOffset).multiplyScalar(1 / offLen);
            const radial = vel.x * tmpDir.x + vel.z * tmpDir.z;
            if (radial > 0) {
              vel.x -= tmpDir.x * radial;
              vel.z -= tmpDir.z * radial;
            }
          }
        }
      }

      // Taumeln
      mesh.rotation.x += prop.angularVelocity.x * dt;
      mesh.rotation.y += prop.angularVelocity.y * dt;
      mesh.rotation.z += prop.angularVelocity.z * dt;

      // Schrumpfen („eingesaugt“) – linear über die Falltiefe
      const t = THREE.MathUtils.clamp(pos.y / entry.swallowY, 0, 1);
      const s = 1 - (1 - BOTTOM_SCALE) * t;
      mesh.scale.set(entry.baseScaleX * s, entry.baseScaleY * s, entry.baseScaleZ * s);

      city.updateProp(prop);

      // Verschluckt?
      if (pos.y < entry.swallowY) {
        this.swallow(entry, city, bus);
        // swap-remove
        const last = this.falling.length - 1;
        this.falling[i] = this.falling[last];
        this.falling.length = last;
        this.fallingPool.push(entry);
      }
    }
  }

  private swallow(entry: FallingEntry, city: ICity, bus: EventBus): void {
    const { prop, hole } = entry;
    prop.state = 'swallowed';
    prop.velocity.set(0, 0, 0);
    prop.angularVelocity.set(0, 0, 0);
    // Mesh-Skalierung zurücksetzen, falls die City das Mesh recycelt
    prop.mesh.scale.set(entry.baseScaleX, entry.baseScaleY, entry.baseScaleZ);
    city.removeProp(prop);

    // Gestorbene Löcher schlucken still (kein Score, keine Events)
    if (!hole.alive) return;

    const points = Math.max(1, Math.round(prop.mass));
    hole.score += points;
    // Flächenbasiertes Wachstum: die Lochfläche wächst proportional zur Masse.
    // Dadurch wachsen kleine Löcher spürbar, große nur noch langsam.
    hole.targetRadius = growRadius(hole.targetRadius, points);
    bus.emit('swallow', { hole, prop });
    bus.emit('scoreChanged', { hole });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 3: Wackeln knapp zu großer Props (reine Politur)
  // ─────────────────────────────────────────────────────────────────────────
  private touchWobble(prop: Prop): void {
    for (let i = 0; i < this.wobbling.length; i++) {
      if (this.wobbling[i].prop === prop) {
        this.wobbling[i].touched = true;
        return;
      }
    }
    // Begrenzen – mehr als eine Handvoll wackelt sowieso nie gleichzeitig sichtbar
    if (this.wobbling.length >= 24) return;
    const w = this.wobblePool.pop() ?? ({} as WobbleEntry);
    w.prop = prop;
    w.baseRotX = prop.mesh.rotation.x;
    w.baseRotZ = prop.mesh.rotation.z;
    w.time = 0;
    w.amplitude = 0;
    w.touched = true;
    this.wobbling.push(w);
  }

  private removeWobble(prop: Prop): void {
    for (let i = 0; i < this.wobbling.length; i++) {
      const w = this.wobbling[i];
      if (w.prop === prop) {
        prop.mesh.rotation.x = w.baseRotX;
        prop.mesh.rotation.z = w.baseRotZ;
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
        return;
      }
    }
  }

  private updateWobble(dt: number): void {
    for (let i = this.wobbling.length - 1; i >= 0; i--) {
      const w = this.wobbling[i];
      const mesh = w.prop.mesh;

      // Prop wurde inzwischen verschluckt/fällt → sofort aufräumen (Rotation NICHT zurücksetzen,
      // wenn es fällt, das erledigt startFalling bereits)
      if (w.prop.state !== 'idle') {
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
        continue;
      }

      w.time += dt;
      const targetAmp = w.touched ? 1 : 0;
      w.amplitude += (targetAmp - w.amplitude) * Math.min(1, dt * 10);
      w.touched = false;

      const a = Math.sin(w.time * WOBBLE_FREQ) * WOBBLE_AMPLITUDE * w.amplitude;
      mesh.rotation.x = w.baseRotX + a * 0.6;
      mesh.rotation.z = w.baseRotZ + a;

      if (targetAmp === 0 && w.amplitude < 0.02) {
        mesh.rotation.x = w.baseRotX;
        mesh.rotation.z = w.baseRotZ;
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 4: Weiches Wachstum
  // ─────────────────────────────────────────────────────────────────────────
  private growHoles(dt: number, holes: HoleState[], bus: EventBus): void {
    const k = 1 - Math.exp(-4 * dt);
    for (let i = 0; i < holes.length; i++) {
      const hole = holes[i];
      if (!hole.alive) continue;
      const diff = hole.targetRadius - hole.radius;
      if (Math.abs(diff) < 1e-4) {
        if (hole.radius !== hole.targetRadius) hole.radius = hole.targetRadius;
        continue;
      }
      hole.radius += diff * k;

      // Throttled `grow`-Event: nur bei >1 % Änderung seit dem letzten Event
      const last = this.lastGrowRadius.get(hole.id);
      if (last === undefined || Math.abs(hole.radius - last) > last * 0.01) {
        this.lastGrowRadius.set(hole.id, hole.radius);
        bus.emit('grow', { hole });
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 5: Loch frisst Loch
  // ─────────────────────────────────────────────────────────────────────────
  private holeVsHole(holes: HoleState[], bus: EventBus): void {
    for (let a = 0; a < holes.length; a++) {
      const A = holes[a];
      if (!A.alive) continue;
      for (let b = 0; b < holes.length; b++) {
        if (a === b) continue;
        const B = holes[b];
        if (!B.alive) continue;
        if (A.radius <= B.radius * 1.15) continue;

        const dx = A.position.x - B.position.x;
        const dz = A.position.z - B.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= A.radius - B.radius * 0.4) continue;

        // B wird gefressen
        B.alive = false;
        A.score += Math.floor(B.score * 0.5) + 50;
        // Halbe Fläche des Opfers übernehmen
        A.targetRadius = growRadius(A.targetRadius, Math.floor(scoreForRadius(B.targetRadius) * 0.5));
        bus.emit('holeEaten', { eater: A, victim: B });
        bus.emit('scoreChanged', { hole: A });
      }
    }
  }
}

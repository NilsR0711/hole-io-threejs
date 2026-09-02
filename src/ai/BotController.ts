/**
 * BotController – KI-Gegner.
 *
 * Jeder Bot hat ein Gedächtnis (Ziel, Retarget-Timer, Wander-Winkel, Persönlichkeit).
 * Entscheidungen werden gejittert alle 0,6–1,2 s neu getroffen; Flucht/Jagd wird
 * pro Frame geprüft, da Löcher sich schnell bewegen.
 *
 * Hot-Path-Regel: keine Allokationen pro Frame – Vektoren sind Modul-Temporaries,
 * das Gedächtnis wird pro Bot einmal angelegt und wiederverwendet.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState, Prop } from '../core/types';
import type { IBotController, ICity } from '../core/contracts';

type BotMode = 'wander' | 'food' | 'hunt' | 'flee';

interface BotMemory {
  /** Aktuelles Bewegungsziel (Welt, y=0). */
  target: THREE.Vector3;
  /** Prop, das gerade angepeilt wird (null bei Wander/Jagd). */
  targetProp: Prop | null;
  /** Restzeit bis zur nächsten Neubewertung. */
  retarget: number;
  /** Wanderrichtung für zufällige Ziele. */
  wanderAngle: number;
  /** 0.3–1.0: skaliert Jagd-/Fluchtdistanzen und Retarget-Frequenz. */
  aggression: number;
  mode: BotMode;
}

// Modul-Temporaries
const tmpNear: Prop[] = [];
const tmpDesired = new THREE.Vector3();
const tmpFlee = new THREE.Vector3();

/** Suchradius für Futter. */
const FOOD_RADIUS = 28;
/** Basis-Fluchtdistanz (wird durch Aggression skaliert). */
const FLEE_BASE = 14;
/** Basis-Jagddistanz (wird durch Aggression skaliert). */
const HUNT_BASE = 20;
/** Drehrate (rad/s-Äquivalent für die Richtungs-Interpolation). */
const TURN_RATE = 4;

/** Kleiner deterministischer RNG (mulberry32). */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class BotController implements IBotController {
  private readonly memory = new Map<number, BotMemory>();
  /** Letzter bekannter Loch-Stand (für Respawn-Abstand) */
  private lastHoles: readonly HoleState[] = [];
  private readonly avoidScratch: THREE.Vector3[] = [];
  private readonly rng: () => number;

  constructor(seed: number = 1337) {
    this.rng = makeRng(seed);
  }

  update(dt: number, bots: HoleState[], allHoles: HoleState[], city: ICity): void {
    this.lastHoles = allHoles;
    if (dt <= 0) return;
    const half = city.half;

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      if (!bot.alive) continue;
      const mem = this.getMemory(bot, city);

      // Ziel-Prop inzwischen weg (verschluckt / fällt)? → sofort neu bewerten
      if (mem.targetProp && mem.targetProp.state !== 'idle') {
        mem.targetProp = null;
        mem.retarget = 0;
      }

      mem.retarget -= dt;
      if (mem.retarget <= 0) {
        this.chooseFoodTarget(bot, mem, city);
      }

      // Ziel erreicht (nur bei Wandern relevant) → neues Wanderziel
      if (mem.mode === 'wander') {
        const ddx = mem.target.x - bot.position.x;
        const ddz = mem.target.z - bot.position.z;
        if (ddx * ddx + ddz * ddz < (bot.radius + 1) * (bot.radius + 1)) {
          this.pickWanderTarget(bot, mem, half);
        }
      }

      // Bedrohung / Gelegenheit – pro Frame, da Löcher wenige sind
      const fleeDist = FLEE_BASE * (1.4 - mem.aggression * 0.6);
      const huntDist = HUNT_BASE * (0.6 + mem.aggression * 0.6);
      let threat: HoleState | null = null;
      let threatDist = Infinity;
      let prey: HoleState | null = null;
      let preyDist = Infinity;

      for (let h = 0; h < allHoles.length; h++) {
        const other = allHoles[h];
        if (other === bot || !other.alive || other.id === bot.id) continue;
        const dx = other.position.x - bot.position.x;
        const dz = other.position.z - bot.position.z;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (other.radius > bot.radius * 1.1) {
          if (d < fleeDist && d < threatDist) {
            threat = other;
            threatDist = d;
          }
        } else if (other.radius * 1.2 < bot.radius) {
          if (d < huntDist && d < preyDist) {
            prey = other;
            preyDist = d;
          }
        }
      }

      // Gewünschte Richtung bestimmen
      if (threat) {
        // Flucht: direkt weg, leicht Richtung bisherigem Ziel, damit es nicht in Ecken endet
        tmpFlee.set(bot.position.x - threat.position.x, 0, bot.position.z - threat.position.z);
        if (tmpFlee.lengthSq() < 1e-6) tmpFlee.set(1, 0, 0);
        tmpFlee.normalize();
        // Randnähe: Fluchtvektor zur Mitte biegen
        const edgeX = bot.position.x / half;
        const edgeZ = bot.position.z / half;
        tmpFlee.x -= edgeX * edgeX * edgeX * 1.2;
        tmpFlee.z -= edgeZ * edgeZ * edgeZ * 1.2;
        tmpDesired.set(mem.target.x - bot.position.x, 0, mem.target.z - bot.position.z);
        if (tmpDesired.lengthSq() > 1e-6) tmpDesired.normalize().multiplyScalar(0.25);
        tmpDesired.add(tmpFlee);
        mem.mode = 'flee';
      } else if (prey) {
        tmpDesired.set(prey.position.x - bot.position.x, 0, prey.position.z - bot.position.z);
        mem.mode = 'hunt';
      } else {
        tmpDesired.set(mem.target.x - bot.position.x, 0, mem.target.z - bot.position.z);
        if (mem.mode === 'flee' || mem.mode === 'hunt') {
          mem.mode = mem.targetProp ? 'food' : 'wander';
        }
      }

      if (tmpDesired.lengthSq() > 1e-8) {
        tmpDesired.normalize();
        // Weiche Kurve: dir → desired mit Drehrate
        if (bot.dir.lengthSq() < 1e-6) {
          bot.dir.copy(tmpDesired);
        } else {
          const k = 1 - Math.exp(-TURN_RATE * dt);
          bot.dir.lerp(tmpDesired, k);
          bot.dir.y = 0;
          if (bot.dir.lengthSq() < 1e-6) bot.dir.copy(tmpDesired);
          else bot.dir.normalize();
        }
      }

      // Geschwindigkeit: etwas langsamer als der Spieler
      bot.speed = CONFIG.holeBaseSpeed * 0.92 + bot.radius * CONFIG.holeSpeedRadiusFactor;
      bot.position.x += bot.dir.x * bot.speed * dt;
      bot.position.z += bot.dir.z * bot.speed * dt;
      bot.position.y = 0;

      // Stadtgrenze
      const limit = half - bot.radius;
      let hitBorder = false;
      if (bot.position.x > limit) { bot.position.x = limit; hitBorder = true; }
      else if (bot.position.x < -limit) { bot.position.x = -limit; hitBorder = true; }
      if (bot.position.z > limit) { bot.position.z = limit; hitBorder = true; }
      else if (bot.position.z < -limit) { bot.position.z = -limit; hitBorder = true; }
      if (hitBorder && mem.mode === 'wander') {
        // Vom Rand abprallen: neues Ziel Richtung Mitte
        mem.wanderAngle = Math.atan2(-bot.position.z, -bot.position.x) + (this.rng() - 0.5) * 1.2;
        this.pickWanderTarget(bot, mem, half);
      }
    }
  }

  /**
   * Bot wiederbeleben. Behält 30 % der Punkte (Comeback-Chance, verhindert aber, dass
   * ein gefressener Bot sofort wieder Rang 1 ist). Radius auf Startwert, neue Spawn-Position.
   */
  respawn(bot: HoleState, city: ICity): void {
    bot.radius = CONFIG.holeStartRadius;
    bot.targetRadius = CONFIG.holeStartRadius;
    bot.score = Math.floor(bot.score * 0.3);
    bot.alive = true;
    bot.position.copy(city.findSpawnPoint(bot.radius * 3, this.otherPositions(bot), 25));
    bot.position.y = 0;
    bot.dir.set(0, 0, 0);
    bot.speed = 0;
    this.memory.delete(bot.id);
  }

  /** Positionen aller anderen lebenden Löcher (Respawn soll Abstand halten). */
  private otherPositions(bot: HoleState): readonly THREE.Vector3[] {
    this.avoidScratch.length = 0;
    for (let i = 0; i < this.lastHoles.length; i++) {
      const h = this.lastHoles[i];
      if (h !== bot && h.alive) this.avoidScratch.push(h.position);
    }
    return this.avoidScratch;
  }

  /** Gesamtes Gedächtnis löschen (neue Runde). */
  reset(): void {
    this.memory.clear();
  }

  /** Aggression eines Bots (für HUD/Debug), undefined falls noch nicht initialisiert. */
  getAggression(botId: number): number | undefined {
    return this.memory.get(botId)?.aggression;
  }

  // ─────────────────────────────────────────────────────────────────────────

  private getMemory(bot: HoleState, city: ICity): BotMemory {
    let mem = this.memory.get(bot.id);
    if (!mem) {
      mem = {
        target: new THREE.Vector3(),
        targetProp: null,
        retarget: 0,
        wanderAngle: this.rng() * Math.PI * 2,
        aggression: 0.3 + this.rng() * 0.7,
        mode: 'wander',
      };
      this.memory.set(bot.id, mem);
      this.pickWanderTarget(bot, mem, city.half);
    }
    return mem;
  }

  private chooseFoodTarget(bot: HoleState, mem: BotMemory, city: ICity): void {
    // Aggressive Bots bewerten häufiger neu
    const interval = (0.6 + this.rng() * 0.6) * (1.25 - mem.aggression * 0.5);
    mem.retarget = interval;

    tmpNear.length = 0;
    city.queryNear(bot.position, FOOD_RADIUS, tmpNear);

    const maxR = bot.radius * 0.9;
    let best: Prop | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < tmpNear.length; i++) {
      const p = tmpNear[i];
      if (p.state !== 'idle' || p.radius > maxR) continue;
      const dx = p.mesh.position.x - bot.position.x;
      const dz = p.mesh.position.z - bot.position.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      // Masse pro Weg; leichte Präferenz für Dinge, die relativ zur Lochgröße "satt" machen
      const score = (p.mass / (d + 3)) * (1 + p.radius / bot.radius);
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }

    if (best) {
      mem.targetProp = best;
      mem.target.set(best.mesh.position.x, 0, best.mesh.position.z);
      mem.mode = 'food';
    } else {
      mem.targetProp = null;
      if (mem.mode !== 'wander') this.pickWanderTarget(bot, mem, city.half);
      mem.mode = 'wander';
    }
  }

  private pickWanderTarget(bot: HoleState, mem: BotMemory, half: number): void {
    // Leicht gestreute Fortsetzung der Wanderrichtung, 15–35 Einheiten weit
    mem.wanderAngle += (this.rng() - 0.5) * 1.6;
    const dist = 15 + this.rng() * 20;
    const margin = bot.radius + 4;
    const lim = half - margin;
    let x = bot.position.x + Math.cos(mem.wanderAngle) * dist;
    let z = bot.position.z + Math.sin(mem.wanderAngle) * dist;
    // Außerhalb? → Richtung Mitte drehen
    if (x > lim || x < -lim || z > lim || z < -lim) {
      mem.wanderAngle = Math.atan2(-bot.position.z, -bot.position.x) + (this.rng() - 0.5) * 1.0;
      x = bot.position.x + Math.cos(mem.wanderAngle) * dist;
      z = bot.position.z + Math.sin(mem.wanderAngle) * dist;
    }
    mem.target.set(THREE.MathUtils.clamp(x, -lim, lim), 0, THREE.MathUtils.clamp(z, -lim, lim));
    mem.targetProp = null;
    mem.mode = 'wander';
  }
}

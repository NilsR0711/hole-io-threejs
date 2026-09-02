import type * as THREE from 'three';

/** Kategorie eines verschluckbaren Objekts – bestimmt Punkte & Look. */
export type PropKind =
  | 'lamp' | 'hydrant' | 'bench' | 'trash' | 'mailbox' | 'tree' | 'bush'
  | 'car' | 'truck' | 'bus'
  | 'house' | 'building' | 'tower' | 'human';

/** Ein Objekt in der Welt, das in ein Loch fallen kann. */
export interface Prop {
  id: number;
  kind: PropKind;
  mesh: THREE.Object3D;
  /** Bounding-Radius auf der XZ-Ebene – muss kleiner als Loch-Radius sein, um zu fallen */
  radius: number;
  /** Höhe des Objekts (für Fall-Animation / Tiefe) */
  height: number;
  /** Masse → Punkte & Wachstum */
  mass: number;
  /** Zustand */
  state: 'idle' | 'falling' | 'swallowed';
  /** Loch-ID, in das es fällt */
  fallingInto: number | null;
  /** Fall-Physik */
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  /** Referenz auf das Grid-Zellen-Index für Spatial Hashing */
  cellKey: string;
}

/** Ein Loch – Spieler oder Bot. */
export interface HoleState {
  id: number;
  name: string;
  isPlayer: boolean;
  position: THREE.Vector3;
  radius: number;
  targetRadius: number;
  score: number;
  color: THREE.Color;
  alive: boolean;
  /** Bewegungsrichtung (normalisiert, y=0) */
  dir: THREE.Vector3;
  speed: number;
}

export type GamePhase = 'menu' | 'playing' | 'gameover';

/** Ereignisse, die der Kern feuert – UI/Audio hören darauf. */
export interface GameEvents {
  swallow: { hole: HoleState; prop: Prop };
  holeEaten: { eater: HoleState; victim: HoleState };
  grow: { hole: HoleState };
  tick: { remaining: number };
  phase: { phase: GamePhase };
  scoreChanged: { hole: HoleState };
}

export type EventKey = keyof GameEvents;
export type Listener<K extends EventKey> = (payload: GameEvents[K]) => void;

/** Minimaler typisierter Event-Bus. */
export class EventBus {
  private listeners: { [K in EventKey]?: Set<Listener<K>> } = {};
  on<K extends EventKey>(key: K, fn: Listener<K>): () => void {
    (this.listeners[key] ??= new Set<Listener<K>>() as never).add(fn as never);
    return () => this.off(key, fn);
  }
  off<K extends EventKey>(key: K, fn: Listener<K>): void {
    this.listeners[key]?.delete(fn as never);
  }
  emit<K extends EventKey>(key: K, payload: GameEvents[K]): void {
    this.listeners[key]?.forEach((fn) => (fn as Listener<K>)(payload));
  }
}

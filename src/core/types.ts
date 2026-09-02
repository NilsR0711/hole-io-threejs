import type * as THREE from 'three';

/** Category of a swallowable object – determines points & look. */
export type PropKind =
  // Metro City
  | 'lamp' | 'hydrant' | 'bench' | 'trash' | 'mailbox' | 'tree' | 'bush'
  | 'car' | 'truck' | 'bus'
  | 'house' | 'building' | 'tower' | 'human'
  // Sunset Cove (see world/BeachProps.ts)
  | 'palm' | 'umbrella' | 'lounger' | 'surfboard' | 'beachball' | 'sandcastle' | 'coconut' | 'seagull'
  | 'tourist' | 'jetski' | 'buggy' | 'boat'
  | 'icecream' | 'bar' | 'lifeguard' | 'bungalow' | 'hotel' | 'lighthouse';

/** An object in the world that can fall into a hole. */
export interface Prop {
  id: number;
  kind: PropKind;
  mesh: THREE.Object3D;
  /** Bounding radius on the XZ plane – must be smaller than the hole radius to fall */
  radius: number;
  /** Height of the object (for fall animation / depth) */
  height: number;
  /** Mass → points & growth */
  mass: number;
  /** State */
  state: 'idle' | 'falling' | 'swallowed';
  /** ID of the hole it is falling into */
  fallingInto: number | null;
  /** Fall physics */
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  /** Reference to the grid cell index for spatial hashing */
  cellKey: string;
}

/** A hole – player or bot. */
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
  /** Movement direction (normalized, y=0) */
  dir: THREE.Vector3;
  speed: number;
}

export type GamePhase = 'menu' | 'playing' | 'gameover';

/** Events fired by the core – UI/audio listen to them. */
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

/** Minimal typed event bus. */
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

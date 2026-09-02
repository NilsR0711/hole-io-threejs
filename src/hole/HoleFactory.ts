/** Erzeugt einen vollständig initialisierten HoleState. */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';

export function createHoleState(
  id: number,
  name: string,
  isPlayer: boolean,
  color: number,
  position: THREE.Vector3,
): HoleState {
  return {
    id,
    name,
    isPlayer,
    position: new THREE.Vector3(position.x, 0, position.z),
    radius: CONFIG.holeStartRadius,
    targetRadius: CONFIG.holeStartRadius,
    score: 0,
    color: new THREE.Color(color),
    alive: true,
    dir: new THREE.Vector3(0, 0, 1),
    speed: 0,
  };
}

/**
 * Map themes.
 *
 * A theme describes the look (sky, fog, lights, ground, post-processing) of a map
 * and generates its content through a handful of hooks. City.ts owns the shared
 * machinery (grid layout, spatial hash, footprint overlap tests, place/scatter,
 * spawn search, shadow tracking) and exposes it to the theme as a `CityBuilder`.
 */
import type * as THREE from 'three';
import type { Prop, PropKind } from '../../core/types';
import type { PropHint } from '../Props';

export type MapId = 'metro-city' | 'sunset-cove';

/** Grid constants shared by every map (world units) */
export interface CityLayout {
  /** Edge length of a block */
  readonly block: number;
  /** Width of a road / boardwalk */
  readonly road: number;
  /** Width of the sidewalk strip inside a block */
  readonly sidewalk: number;
  /** Half edge length of the usable block interior */
  readonly interior: number;
  /** Radius around the origin that stays clear (player spawn) */
  readonly plazaClear: number;
}

/** Generation API that City.ts hands to the theme hooks */
export interface CityBuilder {
  /** Seeded PRNG in [0,1) – every random decision must go through it */
  readonly rng: () => number;
  /** Half edge length of the playable square */
  readonly half: number;
  /** Full edge length of the playable square */
  readonly size: number;
  readonly layout: CityLayout;
  /** Road center lines (used for both axes) */
  readonly roadCoords: readonly number[];
  /** Block center coordinates (used for both axes) */
  readonly blockCoords: readonly number[];
  /** Blocks per axis (odd, center block = plaza) */
  readonly blocksPerAxis: number;
  /** Root group of all city meshes */
  readonly root: THREE.Group;
  /** Creates a swallowable prop; null if the spot is taken or outside the map */
  place(kind: PropKind, x: number, z: number, rotY?: number, hint?: PropHint): Prop | null;
  /** Scatters `count` props in a square around (cx, cz); returns how many were placed */
  scatter(kind: PropKind, cx: number, cz: number, count: number, range: number, randomRot?: boolean): number;
  /** Integer in [min, max] from the seeded PRNG */
  irange(min: number, max: number): number;
  /** Flat mesh just above the ground (roads, plazas …) – receives the hole cut-out */
  addOverlay(mesh: THREE.Mesh): void;
  /** Non-swallowable scenery inside the root group (piers, rocks …) */
  addDecor(object: THREE.Object3D): void;
  /** Reserves an axis-aligned area so no prop is placed there */
  addBlocker(x: number, z: number, hx: number, hz: number): void;
}

/** Optional animated objects created by `extras` (e.g. the ocean) */
export interface ThemeExtras {
  update?(dt: number): void;
}

export interface MapTheme {
  readonly id: MapId;
  readonly name: string;
  /** Short English one-liner for the menu card */
  readonly tagline: string;
  /** Two hex colours for the menu card gradient */
  readonly swatch: readonly [number, number];

  // ---- atmosphere
  readonly sky: number;
  readonly fogNear: number;
  readonly fogFar: number;
  readonly ground: number;
  readonly groundPatternStyle: 'asphalt' | 'sand';
  readonly road: number;
  /** Colour of the hole's inner wall (top lip is blended with `ground`) */
  readonly holeInner: number;

  // ---- lighting
  readonly hemi: { readonly sky: number; readonly ground: number; readonly intensity: number };
  readonly sun: { readonly color: number; readonly intensity: number; readonly position: readonly [number, number, number] };
  readonly fill: { readonly color: number; readonly intensity: number; readonly position: readonly [number, number, number] };
  readonly toneMappingExposure: number;
  readonly bloomStrength: number;

  /** Point the idle menu camera orbits around */
  readonly menuFocus: readonly [number, number];

  // ---- generation hooks (called in this order)
  buildRoads(city: CityBuilder): void;
  buildSkyline(city: CityBuilder): void;
  populate(city: CityBuilder): void;
  fillStreets(city: CityBuilder): void;
  /** Scenery outside the prop system (ocean, pier …). Added directly to the scene. */
  extras?(city: CityBuilder, scene: THREE.Scene): ThemeExtras | void;
}

/** Map registry – add new themes here and to the MapId union in MapTheme.ts. */
import type { MapId, MapTheme } from './MapTheme';
import { METRO_CITY } from './metroCity';
import { SUNSET_COVE } from './sunsetCove';

export type { MapId, MapTheme, CityBuilder, CityLayout, ThemeExtras } from './MapTheme';
export { METRO_CITY, SUNSET_COVE };

export const MAPS: readonly MapTheme[] = [METRO_CITY, SUNSET_COVE];

export const DEFAULT_MAP_ID: MapId = 'metro-city';

export function isMapId(id: unknown): id is MapId {
  return typeof id === 'string' && MAPS.some((m) => m.id === id);
}

/** Theme for an id; unknown / missing ids fall back to Metro City. */
export function getMap(id: string | null | undefined): MapTheme {
  return MAPS.find((m) => m.id === id) ?? METRO_CITY;
}

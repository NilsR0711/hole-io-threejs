/** Central game constants. All modules read from here so balancing happens in one place. */
export const CONFIG = {
  /** Round duration in seconds (as in the original: 2 minutes) */
  roundSeconds: 120,
  /** Edge length of the square city (world units, 1 unit ≈ 1 m) */
  citySize: 200,
  /** Starting radius of the player's hole */
  holeStartRadius: 1.8,
  /** Maximum radius */
  holeMaxRadius: 14,
  /**
   * Growth curve: radius = holeStartRadius + growthCoef * points^growthExponent.
   * Flattens out so large holes don't snowball indefinitely
   * (≈200 points → cars, ≈1500 → houses, ≈6000 → high-rises, ≈20000 → towers).
   */
  growthCoef: 0.036,
  growthExponent: 0.553,
  /** Base speed of the hole (units/s), scales slightly with radius */
  holeBaseSpeed: 10,
  holeSpeedRadiusFactor: 0.35,
  /** Number of AI opponents */
  botCount: 5,
  /** Maximum number of holes the ground shader supports (player + bots) */
  maxHoles: 8,
  /** Gravity for falling objects */
  gravity: 28,
  /** Depth below which a fallen object counts as swallowed */
  swallowDepth: -6,
  /**
   * Colors – Metro City defaults. Every map theme (src/world/maps) carries its own
   * palette that overrides these values at runtime.
   */
  colors: {
    sky: 0x0b0f1a,
    fogNear: 60,
    fogFar: 220,
    ground: 0x353a48,
    road: 0x1b1e26,
    holeInner: 0x050508,
  },
} as const;

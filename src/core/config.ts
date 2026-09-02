/** Zentrale Spielkonstanten. Alle Module lesen von hier, damit Balancing an einer Stelle passiert. */
export const CONFIG = {
  /** Spieldauer in Sekunden (wie im Original: 2 Minuten) */
  roundSeconds: 120,
  /** Kantenlänge der quadratischen Stadt (Welt-Einheiten, 1 Einheit ≈ 1 m) */
  citySize: 200,
  /** Startradius des Spieler-Lochs */
  holeStartRadius: 1.8,
  /** Maximaler Radius */
  holeMaxRadius: 14,
  /**
   * Wachstumskurve: radius = holeStartRadius + growthCoef * punkte^growthExponent.
   * Abflachend, damit große Löcher nicht ins Unendliche schneeballen
   * (≈200 Punkte → Autos, ≈1500 → Häuser, ≈6000 → Hochhäuser, ≈20000 → Türme).
   */
  growthCoef: 0.036,
  growthExponent: 0.553,
  /** Grundgeschwindigkeit des Lochs (Einheiten/s), skaliert leicht mit Radius */
  holeBaseSpeed: 10,
  holeSpeedRadiusFactor: 0.35,
  /** Anzahl KI-Gegner */
  botCount: 5,
  /** Maximale Anzahl Löcher, die der Boden-Shader unterstützt (Spieler + Bots) */
  maxHoles: 8,
  /** Gravitation für fallende Objekte */
  gravity: 28,
  /** Tiefe, ab der ein gefallenes Objekt als verschluckt gilt */
  swallowDepth: -6,
  /** Farben */
  colors: {
    sky: 0x0b0f1a,
    fogNear: 60,
    fogFar: 220,
    ground: 0x353a48,
    road: 0x1b1e26,
    holeInner: 0x050508,
  },
} as const;

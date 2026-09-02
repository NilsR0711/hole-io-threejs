# HOLE.IO — Three.js Edition

Ein Browser-Klon von [Hole.io](https://holeio.com/), komplett prozedural gebaut mit **Three.js**, **TypeScript** und **Vite**. Keine externen Assets: Stadt, Fahrzeuge, Gebäude, Partikel und der gesamte Sound werden zur Laufzeit generiert.

## Spielprinzip

Du steuerst ein schwarzes Loch in einer Stadt. Alles, was kleiner ist als dein Loch, fällt hinein: Laternen, Autos, Bäume, Häuser, irgendwann ganze Wolkenkratzer. Mit jedem Schluck wächst du. Fünf KI-Löcher konkurrieren um dieselbe Stadt und können dich verschlucken, wenn sie größer sind. Nach zwei Minuten gewinnt, wer die meisten Punkte hat.

## Steuerung

| Eingabe | Aktion |
|---|---|
| `W A S D` / Pfeiltasten | Bewegen |
| Maus (linke Taste halten) | Bewegen in Richtung des Zeigers |
| Touch | Virtueller Joystick |
| `Enter` / `Space` | Start / Neustart |

## Entwicklung

```bash
npm install
npm run dev
```

Produktions-Build nach `dist/`:

```bash
npm run build
```

## Technik

- **Loch-Rendering:** Der Boden-Shader verwirft Fragmente innerhalb der Loch-Kreise. Objekte unterhalb des Bodens sind dadurch nur durch das Loch sichtbar. Kein Stencil-Buffer, keine Render-Targets.
- **Welt:** Seeded prozedurale Stadt (Straßenraster, Wohnviertel, Downtown, Parks) mit ~1500 Props, geteilte Geometrien/Materialien, Spatial Hash für Abfragen.
- **Physik:** Eigene leichtgewichtige Fall-Simulation (Schwerkraft, Sog zum Lochzentrum, Taumeln).
- **KI:** Bots mit Persönlichkeit (Aggression), Zielsuche, Flucht vor größeren Löchern, Jagd auf kleinere.
- **Post-Processing:** Bloom, Vignette, chromatische Aberration, Screen-Pulse bei großen Schlucken.
- **Audio:** Vollständig synthetisiert per WebAudio, inklusive Ambient-Musik.

Architektur und Modul-Verträge: siehe [CLAUDE.md](CLAUDE.md) und `src/core/contracts.ts`.

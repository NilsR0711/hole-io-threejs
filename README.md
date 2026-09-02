# HOLE.IO — Three.js Edition

A browser clone of [Hole.io](https://holeio.com/), built entirely with **Three.js**, **TypeScript** and **Vite**. No external assets: both maps, their vehicles, buildings, particles and every sound are generated at runtime.

![Gameplay](docs/screenshots/gameplay-mid.png)

## Gameplay

You control a black hole roaming one of two maps. Everything smaller than your hole falls in: street lamps, pedestrians, cars, trees, houses and eventually entire skyscrapers – or, at the beach, tourists, umbrellas, palms, boats, bungalows and hotels. Every bite makes you grow. Five AI holes compete for the same map and will swallow you if they are bigger. When the two-minute round ends, the highest score wins.

| Start screen | Early game |
|---|---|
| ![Menu](docs/screenshots/menu.png) | ![Early game](docs/screenshots/gameplay-early.png) |

| Mid game | Round summary |
|---|---|
| ![Mid game](docs/screenshots/gameplay-late.png) | ![Game over](docs/screenshots/game-over.png) |

## Maps

Pick a map on the start screen; the choice is remembered.

| Map | Description |
|---|---|
| **Metro City** | Night-time grid city: neon-lit towers, houses, parks, parking lots and rush-hour traffic. |
| **Sunset Cove** | Golden-hour beach resort: boardwalks instead of roads, a long beach with umbrellas, loungers, sandcastles, boats and lifeguard towers, a pier reaching into an animated ocean, a lighthouse, palm dunes, cocktail bars, thatched bungalows and pastel hotels. |

| Sunset Cove – start screen | Early game |
|---|---|
| ![Beach menu](docs/screenshots/beach-menu.png) | ![Beach early game](docs/screenshots/beach-early.png) |

| Mid game |
|---|
| ![Beach mid game](docs/screenshots/beach-mid.png) |

## Controls

| Input | Action |
|---|---|
| `W A S D` / Arrow keys | Move |
| Mouse (hold left button) | Move toward the pointer |
| Touch | Virtual joystick |
| `Enter` / `Space` | Start / restart |

## Development

```bash
npm install
npm run dev
```

Production build into `dist/`:

```bash
npm run build
```

Type check only:

```bash
npm run typecheck
```

## How it works

- **Hole rendering:** the ground shader discards fragments inside every hole circle. Objects below ground level are therefore only visible through a hole. No stencil buffer, no render targets.
- **World:** seeded procedural maps with roughly 1,800 props each. `City` owns the shared machinery (grid layout, spatial hash, footprint overlap tests, place/scatter, spawn search, lighting, shadow tracking); a `MapTheme` (`src/world/maps/`) supplies the palette, lights, post-processing values and the generation hooks that fill roads, blocks and horizon. Geometries and materials are shared; a spatial hash answers proximity queries.
- **Themes:** Metro City (asphalt grid, dark skyline) and Sunset Cove (plank boardwalks, sand shader, single-mesh animated ocean with rolling waves and a foam line, pier, lighthouse). Adding a map means adding a theme file and its prop kinds.
- **Physics:** a lightweight custom fall simulation (gravity, pull toward the hole centre, tumbling, shrinking).
- **Growth:** hole radius follows a flattening curve of the score, so small holes grow quickly while large ones slow down instead of snowballing.
- **AI:** bots with personality (aggression), food seeking, fleeing from bigger holes and hunting smaller ones. Eaten bots respawn after a short delay.
- **Post-processing:** bloom, vignette, chromatic aberration and a screen pulse on big swallows.
- **Audio:** fully synthesised with WebAudio, including an ambient music loop.
- **UI:** glassy HUD with timer, leaderboard and size meter; start and game-over screens; mobile layout with a touch joystick.

## Project structure

```
src/
  main.ts              bootstrap
  core/                config, types, module contracts, game loop, input, camera
  world/               theme-driven city, prop factories (city + beach), map themes (maps/)
  hole/                ground shader with hole cut-out, hole visuals, player controller
  physics/             swallow system, growth, hole-vs-hole
  ai/                  bot controller and names
  ui/                  HUD, menu, styles
  audio/               WebAudio synthesiser
  fx/                  post-processing and particles
```

Module interfaces live in `src/core/contracts.ts`.

## License

MIT

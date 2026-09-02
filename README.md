# HOLE.IO — Three.js Edition

A browser clone of [Hole.io](https://holeio.com/), built entirely with **Three.js**, **TypeScript** and **Vite**. No external assets: the city, vehicles, buildings, particles and every sound are generated at runtime.

![Gameplay](docs/screenshots/gameplay-mid.png)

## Gameplay

You control a black hole roaming a city. Everything smaller than your hole falls in: street lamps, pedestrians, cars, trees, houses and eventually entire skyscrapers. Every bite makes you grow. Five AI holes compete for the same city and will swallow you if they are bigger. When the two-minute round ends, the highest score wins.

| Start screen | Early game |
|---|---|
| ![Menu](docs/screenshots/menu.png) | ![Early game](docs/screenshots/gameplay-early.png) |

| Mid game | Round summary |
|---|---|
| ![Mid game](docs/screenshots/gameplay-late.png) | ![Game over](docs/screenshots/game-over.png) |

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
- **World:** seeded procedural city (road grid, residential blocks, downtown, parks, parking lots) with roughly 1,800 props. Geometries and materials are shared; a spatial hash answers proximity queries.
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
  world/               procedural city and prop factory
  hole/                ground shader with hole cut-out, hole visuals, player controller
  physics/             swallow system, growth, hole-vs-hole
  ai/                  bot controller and names
  ui/                  HUD, menu, styles
  audio/               WebAudio synthesiser
  fx/                  post-processing and particles
```

Module interfaces live in `src/core/contracts.ts`; see [CLAUDE.md](CLAUDE.md) for architecture notes.

## License

MIT

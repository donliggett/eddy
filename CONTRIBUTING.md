# Contributing to Eddy

Plain ES modules, Node 20 or newer, no dependencies, no build step. `npm test` runs
everything in `test/` with Node's built-in runner in about two seconds. When
experimenting, point Eddy at a scratch data folder with `--home <folder>` (or
`EDDY_HOME`); the default is your real `~/.eddy`.

Why things are the way they are is in [docs/DECISIONS.md](docs/DECISIONS.md); read it
before changing behavior, and add an entry when you do.

## Deliberate constraints

Open an issue to discuss before changing any of these.

- **Signals, not content.** `SIGNALS` in `src/context.js` is the only way context gets
  in. Every entry is an enum, a bounded number or a boolean. Do not add a free-text
  signal, do not log or store a process name, window title or calendar text, and do not
  accept unknown keys. The desktop sensor forwards a category only; the calendar reader
  keeps times only.
- **A hold never blocks the user, and always blocks agents and passive mode** (except
  `duck` and `stop`). The check is `Desk.guard`. New steering methods must call it.
- **All state changes go through the Desk.** MCP tools, the player's API and the CLI
  call Desk methods with an actor. Do not mutate state from a transport.
- **Changes land on musical boundaries.** Mood eases from a bar line to a bar line;
  notes are written per bar; sources swap on phrase lines. Only duck, stop and the
  player's own volume fader act at once.
- **`web/shared/` stays pure.** No DOM, no audio, no clock, no `Math.random` (use
  `rng.js`). The server and the tests import these files.
- **The server never decodes audio.** Browsers do. `audioinfo.js` reads headers only.
- **No dependencies, no build step, no accounts, no paid services.**
- **Saved formats are user data:** `eddy-mode/1` (`<home>/modes/*.json`),
  `eddy-score/1` (`score.json`), `eddy-bed/1` (`bed.json`), plus `state.json` and
  `config.json`. A breaking change needs a migration where the file is read.
- **Removing means moving to `<home>/trash/`.** The only real delete is an upload's
  staging copy after ingest.
- **No copyrighted music** in tests or demo content. The demo is rendered from code.

## Conventions

- Mood controls are the nine in `web/shared/controls.js`, each 0 to 1. Everything that
  lists controls (MCP schemas, faders, validation) is generated from that array. A new
  control needs a default in `DEFAULT_MOOD` so moods saved before it still load.
- A palette chosen with `set_source` is an override on the desk (`paletteOverride`),
  like a source override: it lasts until the mode changes and is baked in by saving.
- Starter modes (`src/presets.js`) are never installed by default. The core list stays
  at five.
- Bar positions are zero-based floats inside the engine; anything shown to a person is
  one-based.
- A source (`web/engine/sources.js`) implements `load`, `begin`, `bar`, `tick`,
  `release`, `tempo`, `harmony`, `describe`. Adding a fourth kind of source means one
  class there, one branch in `Engine.createSource`, and a source type in `modes.js`.
- Tool errors an agent can act on are `DeskError` or `HeldError`; they come back as
  tool results with `isError: true`, not as protocol errors.
- The sound has not been judged by ear. `docs/LISTENING.md` is the human check.

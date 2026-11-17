# Eddy

An MCP server that lets any AI agent score your day. The agent reads what you are doing
and steers a generative soundscape to fit: steady and forward-moving while you drive,
low-key while you debug, sparse while you write.

The agent sets direction and the engine plays. The agent never composes notes. It picks
a mode and adjusts nine mood controls now and then, and the engine eases toward them on
bar lines, like a DJ riding faders. Between calls the music runs on its own.

No dependencies, no build step, no accounts. v1 plays in a browser tab or a desktop
window. Mobile is later.

## Try it

You need Node 20 or newer, and Edge, Chrome or Firefox.

```
npm run demo
```

```
npm start
```

Open http://127.0.0.1:3339/ and press **Start listening** (browsers need a click before
they play sound). `npm run demo` is optional: it renders a small stem score, a bed and
a MIDI score so every kind of source has something to play. With ffmpeg on the PATH it
also makes a FLAC stem and an MP3 bed.

For a window of its own instead of a tab:

```
node bin/eddy.js desktop
```

That starts Eddy in the background and opens the player as an app window (Edge or
Chrome in app mode, with its own profile under the data folder). That window may start
audio without a click, so it can run unattended. `node bin/eddy.js quit` stops the
background daemon.

To have `eddy` on your PATH, run `npm link` once in this folder. The rest of this page
writes `eddy`; `node bin/eddy.js` is the same thing.

## Connect an agent

Eddy speaks MCP two ways. Both reach the same running Eddy.

**Streamable HTTP**, for clients that connect to a URL:

```
http://127.0.0.1:3339/mcp
```

**stdio**, for clients that launch a command. Use the full path to `bin/eddy.js`:

```json
{
  "mcpServers": {
    "eddy": { "command": "node", "args": ["/full/path/to/eddy/bin/eddy.js", "mcp"] }
  }
}
```

The stdio command is a thin pipe to the daemon and starts it if it is not running. The
player page shows both forms, with the right path filled in, under "Connect an agent".

Then say something like "use Eddy to score my session, I'm about to debug the importer".
Eddy sends the agent short instructions when it connects: read the state first, change
things rarely, signals only, and stop when a hold is on.

## The MCP surface

Eighteen tools. Every tool that changes something answers with what changed and where
it lands ("from the next bar line, easing over 2 bars").

| Group | Tool | What it does |
| --- | --- | --- |
| Read | `get_state` | Mode, mood (target, with offsets, and sounding now), source, tempo and bar, hold, passive mode, context signals, whether a player is open |
| Steer | `set_mode` | Switch mode by id or name |
| | `set_mood` | Set controls to exact values, over a number of bars |
| | `nudge` | Move controls up or down from where they are ("a bit brighter") |
| | `set_source` | Play the mode through the synth (in any palette), a score or a bed |
| | `duck` | Drop the level for a few seconds, then return |
| | `stop`, `play` | Fade out and stop; start again |
| | `set_passive` | Turn passive mode on or off |
| Moments | `send_moment` | An event (tests passed, task done) becomes a small gesture in key, on the beat |
| Respect the user | `hold` | No changes from agents or passive mode for N minutes |
| | `release_hold` | End a hold the agent set. One set in the player can only be released there |
| Learn | `log_feedback` | The user's words about the music; adjusts now and teaches the mode |
| Library | `list_modes`, `save_mode` | See every mode; save the current sound as a mode, or tune one |
| | `list_library`, `ingest` | Browse scores and beds; add a folder or file |
| Context | `report_context` | Signals for passive mode. Categories and counts only |

Resources: `eddy://state`, `eddy://modes`, `eddy://library`, `eddy://guide`.
Prompt: `score_my_session`.

While a hold is on, steering tools return an error result that says how long is left
and tells the agent not to retry. `duck` and `stop` still work: less sound is never the
wrong side of a hold.

## Modes and mood controls

| Mode | Feel | Palette |
| --- | --- | --- |
| Drive | Steady, forward motion; stays clear of navigation prompts | Motorik: plucked sequences, round bass, soft kit |
| Debug | Low-key and even; nothing hooky that pulls attention | Lowlight: soft pads, a sub, quiet clicks |
| Write | Sparse and roomy; silence is allowed | Paper: felted keys in a large room |
| Focus | Close to static, very slow drift | Stillwater: an open fifth that breathes |
| Wind down | Warm, gradually fading | Ember: slow warm chords; fades out over 45 minutes |

A mode is a preset of the nine controls, a palette, a sound source and a few
behaviors. Each control runs from 0 to 1:

| Control | 0 | 1 | What it moves |
| --- | --- | --- | --- |
| energy | still | driving | Tempo and force |
| density | thin | full | How many things sound at once |
| brightness | dark | bright | Filters and register |
| tension | settled | uneasy | Chord color and scale, from consonant to unresolved |
| pulse | floating | steady | How clearly a beat is marked |
| space | close | vast | Reverb, tails and note length |
| melody | none | tuneful | How much foreground line there is |
| grit | clean | abrasive | Saturation and dirt, on any source. Off in the core modes |
| volume | silent | full | Overall level |

Modes are yours to tune. Move the faders (or have the agent nudge) and press
**Save to Debug**: the tuned copy is saved and can be reset. **Save as new** makes a
custom mode. An agent does the same with `save_mode`.

**[docs/CUSTOMIZING.md](docs/CUSTOMIZING.md) is the guide to making it sound the way
you want**: what each control does to each kind of source, palettes, behaviors,
feedback, recipes, and where to change the code.

### Palettes, and a darker industrial sound

A palette is the set of instruments and scales live synthesis plays with. Any mode can
be played through any palette: pick one under **Sound source** in the player, run
`eddy palette foundry`, or have the agent call `set_source` with a `palette`.

Besides the five the core modes use, there are two industrial palettes: **foundry**
(distorted bass, wired sequences, struck metal and steam on a machine pulse) and
**substation** (a low electrical hum with distant metal). With the grit control and
their darker scales they make a sound the core modes cannot. Three starter modes are
built from them and are one click or one command away:

| Starter mode | Feel |
| --- | --- |
| Machine room | Driving and mechanical; distorted bass, metal on the backbeat, no tune to follow |
| Night shift | Slow, heavy and dim; a lopsided thud under a clipped pad |
| Substation | A low electrical hum in a large dark room; distant metal, no beat |

```
eddy presets add all
```

Or use "Add a starter mode" under **Modes** in the player. Once added they are ordinary
modes of yours.

Behaviors a mode can set (in its JSON, or through `save_mode`): `drift` and
`driftMinutes` (how far and how slowly it wanders by itself), `fadeMinutes` (fade to
silence, then stop), `typingPullback` (how far it recedes while you type), `moments`
(how audible gestures are), `voiceClear` (keep the speech band clear), `silence` (how
readily bars are left empty), `hooks` (false: never repeat a melodic figure), `even`
(flatten dynamics).

Small moments are part of a mode. While you type, the music recedes and fills back in
when you pause, by as much as the mode's `typingPullback` says. A `tests_passed` moment
is a quiet resolve in Debug and barely anything in Focus.

## How a change lands

| What changed | When you hear it |
| --- | --- |
| Mood controls | Start moving on the next bar line, arrive on a bar line (2 bars for a nudge, 4 by default) |
| The notes | Each bar is written at its bar line from the mood at that moment, so never mid-bar |
| Palette or source | Swaps on the next four-bar phrase line with a two-bar crossfade |
| Duck, stop, the player's volume fader | At once, on the output level only |

In the player, each fader's handle is where the control is heading and the fill is what
is sounding. A line under the mode name says which bar a change starts and lands on.

## Sound sources

Eddy plays whatever you feed it. It accepts WAV, FLAC, MP3 and MIDI.

### Adaptive scores

Layered stems grouped into states. Mood decides which state plays and which layers are
in. Drop a folder on the player, or:

```
eddy ingest "D:/Music/my-score"
```

File names carry the tags, split on `_`, `-`, spaces or dots:

```
calm_pad_i1.wav      state "calm", role pad, enters at intensity level 1
calm_lead_i4.flac    state "calm", role melody, enters at level 4
flow_drums_i3.mp3    state "flow", role drums, enters at level 3
flow_riser.wav       a stinger, played into the switch to "flow"
```

- **State**: the first word, if several files share a few first words. Or put each
  state's stems in its own subfolder. One state is fine.
- **Role**: `pad`, `texture`, `bass`, `keys`, `pulse`, `drums`, `melody` (and common
  words for them: `lead`, `perc`, `arp`, `strings`, ...). The melody control rides
  melody layers and the pulse control rides drums and pulse layers.
- **Intensity**: `i1` to `i5`. Intensity is the average of energy and density unless
  the score says otherwise. Without a level, a layer enters by role (pads first, drums
  late). The first layer of each state always sounds.
- **Tempo**: `96bpm` in any name, or `--bpm 96`. Otherwise it is read from the loop
  length, assuming whole bars of 4/4.
- **Stingers**: `riser`, `fill`, `stinger`, `transition` or `sweep` in the name.

States get an anchor, a point in mood space; the mood belongs to the nearest anchor,
with a little hysteresis so it does not flap at a border. Names like `calm`, `flow`,
`peak` and `tense` are placed sensibly; others are spread along energy. A switch waits
for a phrase line, plays the stinger into it, and crossfades over two bars.

Ingesting writes `score.json` next to the copied stems in `<home>/library/scores/<id>/`.
Edit it to move an anchor, retag a layer or change the rules. You can also put your own
`score.json` in the folder before ingesting:

```jsonc
{
  "format": "eddy-score/1",
  "name": "Harbor",
  "tempo": 96, "meter": 4, "phraseBars": 4, "loopBars": 4,
  "key": { "root": 2, "scale": "major" },          // optional; lets gestures play in tune
  "intensity": { "energy": 1, "density": 1 },      // which controls drive intensity, and how much
  "hysteresis": 0.06,
  "states": [
    { "id": "calm", "anchor": { "energy": 0.2, "tension": 0.1 } },
    { "id": "flow", "anchor": { "energy": 0.5, "tension": 0.2 }, "enter": { "on": "phrase", "crossfadeBars": 2 } }
  ],
  "layers": [
    { "file": "calm_pad_i1.wav", "state": "calm", "role": "pad", "intensity": [0, 1], "gain": 1 },
    { "file": "flow_drums_i4.wav", "state": "flow", "role": "drums", "intensity": [0.6, 1] }
  ],
  "transitions": {
    "layerFadeBars": 1, "crossfadeBars": 2, "switchOn": "phrase",
    "stingers": [{ "file": "flow_riser.wav", "to": "flow", "leadBars": 1, "gain": 0.8 }]
  }
}
```

A **MIDI file** is a score too: each track becomes a layer played by Eddy's own voices,
with roles guessed from track names, channel 10 and register, and the key heard from
the notes.

### Long-form beds

One piece of audio, or a short generated texture, stretched into a slow bed.

```
eddy ingest "D:/Music/texture.flac"
```

The player smears the source with overlapping grains while a read head creeps through
it many times slower than real time, so thirty seconds lasts hours without repeating
exactly. The source is split into scenes where its loudness and brightness change; the
mood picks the scene that fits (by energy and brightness) and scenes crossfade over
about forty seconds. Density thickens it an octave down, melody adds a shimmer an octave
up, tension detunes, pulse adds a slow tremolo. `bed.json` holds `stretch`, `scenes`,
`sceneMinutes` and `crossfadeSeconds`. `--kind bed` on a MIDI file plays its notes many
times slower as overlapping pads.

### Live synthesis

The built-in generator, so Eddy works with nothing ingested. A seeded composer writes
each bar from the mood (chords, bass, percussion, arpeggios, melody) and a few small
synth voices play it. There are seven palettes (`web/shared/palettes.js`), listed in
[docs/CUSTOMIZING.md](docs/CUSTOMIZING.md).

To hear a source, pick it under **Sound source** in the player or call `set_source`. It
lasts until the mode changes; save the mode to make it stick.

## Passive mode

With passive mode on, Eddy chooses modes by itself from context, with no agent:

| Context | Result |
| --- | --- |
| A phone connected to the car, or told "driving" | Drive, at once |
| Told coding, writing, reading, winding down | Debug, Write, Focus, Wind down, at once |
| A code editor or terminal in focus | Debug |
| A writing or notes app in focus | Write |
| A calendar focus block | Focus |
| Tests failing | Debug |
| Late evening (after 21:30) and nothing else | Wind down |
| Nothing in particular | Focus |
| On a call, calendar busy, a media player in focus | Steps aside completely, returns after |
| Idle 15 minutes / 45 minutes | Quieter / silent, until you are back |

It is patient: a suggestion has to hold for 45 seconds and switches are at least three
minutes apart, except for the car and for anything you say outright. A mode you pick by
hand stays until the context suggests something different. A hold freezes it.

## Context and privacy

Eddy uses signals, not content. It can know that you are typing, never what you type.

Every signal is a fixed category, a number or yes/no. This is the whole list, from
`src/context.js`:

| Signal | Values |
| --- | --- |
| `activity` | coding, debugging, writing, reading, focus, driving, meeting, winding_down, away |
| `app` | editor, terminal, docs, notes, browser, comms, call, media, design, game, other |
| `typing` | none, light, steady, burst |
| `typing_cpm` | a count per minute |
| `idle_seconds` | a number |
| `calendar` | free, busy, focus_block |
| `next_event_minutes` | a number |
| `car_connected` | true or false |
| `tests` | passing, failing |

Anything else is refused with a message and not stored. There is no field that could
hold a window title, a file name, a message or a calendar entry. Signals expire if
nobody refreshes them (typing after 20 seconds, app focus after 5 minutes). The player
shows everything Eddy currently knows, who reported it and when, under "What Eddy
knows", with a button to forget it all.

Where signals come from, all off until you turn them on:

- **An agent**, with `report_context`. Or you, with the buttons in the player or
  `eddy context activity=writing`.
- **The desktop sensor** (Windows). Turn it on in the player or with
  `eddy start --sense`. It reports the *kind* of app in focus (the process name is
  mapped to a category and dropped), idle time, and typing pace. Typing pace comes from
  the system's last-input timestamp and whether the pointer moved. There is no keyboard
  hook and no key is ever read. Clicks count too, which is fine for a pace.
- **A calendar**: an `.ics` file or URL you give it in the player. Only start and end
  times and recurrence are read; titles, descriptions and attendees are skipped as the
  file is parsed. All-day events are ignored. Recurrence support is basic (daily,
  weekly with days, monthly, yearly).
- **A phone connecting to the car**: have a phone automation post
  `{"signals":{"car_connected":true}}` to `/api/do/context`. Mobile playback is out of
  scope for v1, so this only matters if the machine running Eddy is in the car.
- **Coding tools**, as moments:

```
eddy moment tests_passed
```

A test script can end with `&& eddy moment tests_passed || eddy moment tests_failed`; a
git hook or an agent hook can call the same command.

Eddy listens on 127.0.0.1 only and refuses requests whose Host or Origin is not local,
so a web page cannot reach it. To listen on another interface, set `host` in
`config.json` and `EDDY_TOKEN`; callers from other machines must send the token.

## Command line

```
eddy help
```

| Command | |
| --- | --- |
| `eddy start [--port N] [--sense] [--open]` | Run the daemon in this terminal |
| `eddy desktop` / `eddy open` / `eddy quit` | Background daemon plus app window / open in the browser / stop it |
| `eddy mcp` | MCP over stdio |
| `eddy status` | What is playing |
| `eddy mode <name>`, `eddy nudge <control> <amount>`, `eddy set <control> <value>` | Steer |
| `eddy palette [name]` | List palettes, or play this mode through one |
| `eddy save ["New name"] [--feel "..."]` | Keep the current sound: tune this mode, or make a new one |
| `eddy presets [add <name>\|all]` | Starter modes beyond the core five |
| `eddy moment <type>`, `eddy feedback "<words>"` | Moments and feedback |
| `eddy hold <minutes>`, `eddy release`, `eddy passive on\|off` | Hold and passive mode |
| `eddy context key=value ...` | Report signals |
| `eddy ingest <path> [--kind score\|bed] [--name N] [--bpm N] [--key "D minor"]` | Add content |
| `eddy demo [--force]`, `eddy library` | Demo content; list the library |

The command line acts as you, so a hold does not block it. `--home <folder>` or
`EDDY_HOME` uses a different data folder; `--port` or `EDDY_PORT` a different port.

## Where things are kept

Everything is plain files under `~/.eddy`:

```
config.json            port, host, sensors, calendar, passive-mode timings
state.json             what was playing, so a restart resumes it
modes/<id>.json        tuned core modes and custom modes (eddy-mode/1)
library/scores/<id>/   score.json (eddy-score/1) and stems, or notes.json for MIDI
library/beds/<id>/     bed.json (eddy-bed/1) and the source audio
feedback.jsonl         one line per piece of feedback
trash/<date>/          anything removed through Eddy
desktop-profile/       the app window's browser profile
```

## How it is built

```
agent ──MCP──► src/mcp.js ─┐
player buttons, CLI ──────►├─► src/desk.js ──snapshot (SSE)──► web/engine ──► sound
passive mode, sensors ────►┘      │                               │
                                  └◄──── what is sounding ────────┘
```

- **The desk** (`src/desk.js`) is the only place state changes. Every caller names
  itself (`agent`, `user`, `passive`), which is how a hold knows whom to refuse. It
  publishes a snapshot: mode, mood, offsets, how the change should land.
- **The engine** (`web/engine/engine.js`) keeps a bar clock on the audio clock, eases
  the mood with `Glide`, asks the active source to write each bar at its bar line, and
  swaps sources on phrase lines. It reports what is sounding back to the desk.
- **Sources** (`web/engine/sources.js`): `SynthSource`, `ScoreSource`, `BedSource`,
  one interface.
- **Decisions are pure** (`web/shared/`): the composer, the glide, score states and
  layer levels, bed scenes, MIDI. No audio, no clock, so tests can check them.

To extend it:

| To add | Change |
| --- | --- |
| A palette | An entry in `web/shared/palettes.js` |
| A voice | A function in `web/engine/voices.js`, and its level in `MIX` |
| A core mode | An entry in `CORE_MODES` (`src/modes.js`) |
| A moment | An entry in `MOMENTS` (`src/desk.js`); a new gesture also needs a case in `web/engine/gestures.js` |
| A feedback phrase | `FEEDBACK_TAGS` and `KEYWORDS` in `src/feedback.js` |
| A signal | An entry in `SIGNALS` (`src/context.js`), then use it in `src/passive.js`. Categories, numbers or yes/no only |
| An MCP tool | An entry in `TOOLS` (`src/mcp.js`) that calls a Desk method |
| A sensor for another platform | A helper that prints the same JSON lines as `src/sensors/windows.ps1`, started from `desktop.js` |
| A kind of source | A class in `web/engine/sources.js`, a branch in `Engine.createSource`, a type in `src/modes.js` |

[CONTRIBUTING.md](CONTRIBUTING.md) lists the constraints that are deliberate, and
[docs/DECISIONS.md](docs/DECISIONS.md) why things are the way they are.

## Tests

```
npm test
```

97 tests, about two seconds, no browser needed. They cover the glide (changes start and
arrive on bar lines, with no jumps), what each mode composes, the desk (hold, moments,
feedback, saving, the Wind down fade), signals and passive mode, the calendar reader,
ingesting every format, the score and scene models, and MCP: the protocol in process,
then over real HTTP, server-sent events and a real stdio bridge. Also the grit control
(off by default, old moods still load), the industrial palettes (in scale on every
rung, machine percussion identical within a phrase), palette switching and the starter
modes.

## Platform support

Tested in Chromium on Windows, with the official MCP SDK client over both HTTP and
stdio. Firefox, Safari, macOS and Linux are untested. The desktop sensor is Windows
only; the rest should work anywhere Node 20 and a browser do.

Tests measure timing, levels and which notes are played, not whether it sounds right.
[docs/LISTENING.md](docs/LISTENING.md) is a fifteen-minute listening pass for that,
worth making after changing voices, palettes or the mix.

## Later

- Mobile playback, including driving, where "stays clear of navigation prompts" gets
  its real test. Today Drive carves the speech band and `duck` exists for prompts.
- Sensors for macOS and Linux.
- Learning from the feedback log across modes, not only within one.

## License

Copyright (C) 2026 Don Liggett

Eddy is free software under the GNU Affero General Public License, version 3 or (at
your option) any later version. See [LICENSE](LICENSE). If you run a modified Eddy as
a service for other people, the AGPL asks you to offer them its source.

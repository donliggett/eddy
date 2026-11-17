# Decisions log

Newest last. Each entry: what was decided, why, and what it costs.

## 2026-11-16

**1. One daemon holds the state; players and agents are clients of it.**
An agent may come and go, there may be several of them, and the sound has to keep
playing between calls. So a small local server (`src/server.js`) owns what should be
playing, and everything else connects to it: the browser player over server-sent
events, agents over MCP, the command line over a small HTTP API. Cost: the user has to
have the daemon running. `eddy mcp` and `eddy desktop` start it in the background when
it is not.

**2. The engine runs in the browser, on Web Audio.**
Eddy plays in a browser and on the desktop. A browser engine gives both: a tab, or
the same page in a chromeless app window (`eddy desktop` opens Edge or Chrome in app
mode with its own profile, which is also allowed to start audio without a click). It
also means the browser decodes WAV, FLAC and MP3, so the server needs no codecs. Cost:
nothing sounds until a player is open, and `get_state` says so when none is.

**3. No dependencies and no build step, including for MCP.**
The MCP surface Eddy needs (initialize, tools, resources, one prompt) is a few hundred
lines of JSON-RPC, so `src/mcp.js` implements it directly and answers POSTs with plain
JSON, which Streamable HTTP allows. Checked against the official SDK client
(`@modelcontextprotocol/sdk` 1.32.2) over both transports. Cost: a future protocol
revision has to be followed by hand; `PROTOCOL_VERSIONS` is the list to extend.

**4. stdio is a pipe to the daemon, not a second server.**
`eddy mcp` forwards each JSON-RPC line to `/mcp` and prints the reply. A stdio agent,
an HTTP agent and the player therefore all see the same Eddy, and the music does not
stop when the agent's process exits.

**5. Changes land on musical boundaries in three ways.**
Mood values start moving on the next bar line and arrive on a bar line (`Glide`). Notes
are composed one bar at a time, at the bar line, from the mood as it stands then.
Palette and source changes swap on a four-bar phrase line with a two-bar crossfade.
Only duck, stop and the volume fader in the player act at once, and only on output
level. Cost: a change can take up to a bar to be heard at all, about four seconds in
the slowest modes. That delay is the product working as described.

**6. A source swap takes the new tempo at once.**
The first version glided tempo by 2.5 BPM per bar across a mode change, and Focus to
Drive spent nineteen bars playing Drive at a crawl. Inside one source, tempo still
glides with energy; across a swap it steps, under the crossfade.

**7. Musical decisions are pure functions; audio is thin.**
`web/shared/` holds everything that decides what to play (glide, composer, score state
and layer levels, bed scenes, MIDI) with no audio, DOM or clock, so Node tests can
check that Drive keeps a kick on every beat or that Debug never writes a motif. Cost: the server imports a few modules from `web/shared/`, which
looks odd until you know why.

**8. Adaptive scores are a state model on the existing engine.**
An adaptive score is stems tagged with states and intensity. Each state has an anchor in
mood space; the mood belongs to the nearest anchor, with hysteresis so it does not flap
on a border, and each state has its own entry rules. This is the model adaptive game
music commonly uses. It needs no second engine: the score's stems play through the same
mixer and scheduler as everything else.

**9. Stems are re-triggered every loop, not looped by the buffer.**
MP3 files carry encoder padding and stems are not always an exact number of bars. A
buffer loop would drift against the bar grid; starting each pass on its bar line cannot.
Stems with tails ring over the next pass, which is usually what you want.

**10. Beds are stretched by granular smearing, live.**
Overlapping one-second grains read from a head that creeps through the source at
`1/stretch` speed. A half-minute texture lasts hours and never repeats exactly, with no
offline render and no stored output. Scenes are found by the player the first time it
decodes the audio (loudness and zero-crossing rate per second, cut where they change)
and kept in `bed.json`. Cost: beds are a texture of the source, not a faithful slow
playback of it.

**11. Signals, not content, is enforced by a table.**
`src/context.js` lists every accepted signal as an enum, a number range or a boolean.
There is no free-text field. Anything not in the table is refused with a message, and
the MCP schema for `report_context` has no other properties. The desktop sensor maps a
process name to a category in the same function that reads it and forwards only the
category. The calendar reader keeps only times.

**12. Typing pace without a keyboard hook.**
On Windows, typing pace is estimated from `GetLastInputInfo` (a timestamp) and whether
the pointer moved: tenths of a second with new input and a still pointer. No key is
read and nothing is hooked. Cost: clicks and scrolling count as typing. It is a pace,
which is all the music needs.

**13. A hold stops agents and passive mode, never the user.**
Every change names its actor. Agents and passive mode are refused while a hold is on;
the player's own controls are not. `duck` and `stop` stay available to agents, because
less sound is never the wrong side of a hold. A hold set in the player can only be
released there; one an agent set at the user's request can be released by an agent.

**14. Reactive touches are offsets, not changes to the mood.**
Typing pullback, idle thinning, the Wind down fade and passive mode's stepping aside
are kept as separate offsets and added to the mood the user or agent set. Saving a mode
saves the mood, not the offsets, so a mode saved while typing is not saved thin.

**15. Passive mode is patient.**
A suggestion has to hold for 45 seconds, and switches are at least three minutes apart,
except for the car and for anything the user says outright. A mode picked by hand while
passive mode is on stays until the context suggests something different.

**16. Feedback learns by half.**
Each feedback tag is a small set of control changes. They apply now, and half of each
is kept in the mode's `learned` values (capped at ±0.3). Saving a mode bakes the
current values in and clears `learned`.

**17. Removing goes to a trash folder.**
Modes and library items removed through Eddy are moved to `<home>/trash/<date>/`.
Nothing is deleted except the staging copy of an upload after it has been ingested.

**18. Levels were set by measurement.**
A first pass left Focus and the demo bed about 14 dB quieter than the other modes. The
drone voice was raised, and a bed now gets a make-up gain from the loudness of its whole
source (so a quiet scene stays quieter than a loud one, but a quiet file is not a quiet
bed). Every mode now measures between -24 and -16 dBFS RMS at its default volume. That
is a level check, not a mix: which voices are too forward is for the listening pass.

**19. A darker, industrial sound needed new inputs, so three were added.**
It was not reachable from what existed. Brightness down and tension up
gave dark, but every voice was soft, nothing distorted, no palette had metal or a
machine rhythm, and only Lowlight reached phrygian. Added:

- **Grit, a ninth mood control.** The whole mix through a clipper, blended with the
  clean signal, before the brightness filter (so dark and dirty is possible). It is a
  control and not a mode setting so that it can be nudged, eased on bar lines, taught by
  feedback, and used on ingested stems and beds. At zero the clean path is untouched,
  and it defaults to zero, so the core modes and anything saved earlier sound as before.
  Cost: every mood, fader bank and MCP schema has a ninth control.
- **Two palettes, `foundry` and `substation`,** with eight clipped or metallic voices, a
  `machine` percussion style that repeats exactly within a phrase, and the locrian
  scale as the darkest rung. In locrian the drone's fifth becomes a tritone; the fifth
  is now taken from the scale everywhere, which also fixed a latent out-of-scale bass
  note on diminished chords.
- **Palette switching.** A palette used to be reachable only by saving a mode through
  MCP. Now `set_source` takes one, the player has palette buttons, and the CLI has
  `eddy palette`. It is an override that lasts until the mode changes.

**20. Starter modes are offered, not installed.**
Machine room, Night shift and Substation ship in `src/presets.js` and are added with a
click or `eddy presets add`. The core list stays at five, and nobody who did not
ask for industrial modes finds them among their modes.

**21. Grit was calibrated for constant loudness.**
The first version was 6 dB louder at half and full grit and already saturated at half.
The drive now rises exponentially and the clipped signal is turned down as it rises; on
Drive the level stays within about a decibel from 0 to 1 while the crest factor falls
by 8 dB. A clipper also flattens dynamics, so a quiet mode gets somewhat louder at high
grit. That was left alone: correcting it needs a level follower, and it is what people
expect distortion to do.

**22. Sound is judged by listening.**
Tests and measurements of a running player cover the audio clock, bar positions and
output levels. Whether it sounds good is a listening call: [LISTENING.md](LISTENING.md).

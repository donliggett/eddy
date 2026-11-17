# Customizing the output

How to make Eddy sound the way you want, from a fader move to a new instrument. Start
at the top: each section goes one level deeper than the one before, and most of what
people want is in the first three.

| You want | Do this | Section |
| --- | --- | --- |
| More or less of something, now | Move a mood control | [1](#1-the-mood-controls) |
| A different character altogether | Change the palette or the source | [2](#2-palettes-the-instruments) |
| To keep what you found | Save it as a mode | [3](#3-modes-keeping-what-you-like) |
| It to behave differently over time | Set the mode's behaviors | [4](#4-behaviors) |
| It to learn your taste | Give feedback | [5](#5-feedback) |
| Darker, industrial, or another specific sound | Follow a recipe | [6](#6-recipes) |
| Your own audio to respond differently | Edit its manifest | [7](#7-your-own-audio) |
| A sound that does not exist yet | Add a palette or a voice | [8](#8-changing-the-code) |

Everything here can be done three ways: in the player, by asking your agent, or from
the command line. They all end up in the same place.

## 1. The mood controls

Nine controls, each from 0 to 1. They are the same whatever is playing, but what they
move depends on the source.

| Control | Live synthesis | An adaptive score | A long-form bed |
| --- | --- | --- | --- |
| **energy** | Tempo within the palette's range, and how hard notes are struck | Intensity (with density): which layers are in. Also state, if the score's anchors use it | Which scene plays, and shorter, busier grains |
| **density** | How many pad voices, bass, sequence and melody notes | Intensity (with energy) | Thicker: more overlap, and a layer an octave down |
| **brightness** | Filters and register | A filter over the whole mix | A filter, and which scene plays |
| **tension** | Scale (settled to dark) and chord color | State, if anchors use it | Detuning between grains |
| **pulse** | How clearly a beat is marked | Level of `drums` and `pulse` layers | A slow tremolo at the beat |
| **space** | Reverb, echo, longer notes | Reverb and echo | Reverb and echo |
| **melody** | How much foreground line; above 0.5 it gets a repeating figure | Level of `melody` layers | A shimmer an octave up |
| **grit** | The whole mix through a clipper | The same | The same |
| **volume** | Level | Level | Level |

**Grit** is the one that changes the surface rather than the music. At 0 it does
nothing at all. The lower half adds warmth and bite; the top is ruin. It sits before
brightness, so *dark and dirty* is grit up and brightness down. It works on anything,
including your own stems and beds.

Move a control:

- **Player:** drag a fader. The handle is where it is heading; the fill is what you
  hear. A small mark shows where typing, idling or a fade is holding it.
- **Agent:** "a bit darker", "less busy", "more grit". It calls `nudge`.
- **Command line:**

```
eddy nudge brightness -0.15
eddy set grit 0.5
```

A nudge of 0.08 is "a bit", 0.15 is clear, 0.3 is a lot. Changes start on the next bar
line; only volume in the player is immediate.

### Where the steps are (live synthesis)

Most controls are smooth, but a few things switch on at a level. Knowing where saves
guessing.

| Control | At | What changes |
| --- | --- | --- |
| pulse | 0.2 | Bass stops holding and plays twice a bar. Lowlight's clicks begin |
| | 0.3 | A kick (or a thud) on beats 1 and 3 |
| | 0.4 | Offbeat hats (or steam), and metal on the backbeat in the industrial palettes |
| | 0.5 | Four to the bar |
| | 0.55 | Bass plays eighths |
| | 0.7 | With energy above about 0.5: busy hats, or steam on every sixteenth |
| melody | 0.04 | Any foreground notes at all |
| | 0.5 | A motif that comes back (unless the mode sets `hooks: false`) |
| density | 0.1 | Bass enters |
| | 0.35, 0.6 | A drone palette adds its third, then a ninth |
| | 0.45 | The industrial palettes add extra metal hits (once pulse is 0.4 or more) |
| tension | thirds | Each third moves one rung down the palette's scale list, one rung per eight bars |
| | 0.3, 0.6, 0.8 | Chords gain sevenths, then suspend, then cluster |
| energy | 0.6 | Sequences move to sixteenths; bass may jump octaves |
| space | 0.35 | The echo comes in |

## 2. Palettes: the instruments

A palette is what live synthesis plays *with*: its voices, its scales, its tempo range
and whether it has a beat. The mood controls say how much; the palette says of what.
Any mode can be played through any palette.

| Palette | Character | Home and scales (settled to tense) | Tempo | Beat |
| --- | --- | --- | --- | --- |
| `motorik` | Plucked sequences, round bass, soft kit | D: mixolydian, dorian, minor | 98–120 | Kit |
| `lowlight` | Soft pads, a sub, quiet clicks | E: dorian, minor, phrygian | 72–90 | Clicks |
| `paper` | Felted keys in a large room | G: lydian, major, mixolydian | 54–70 | None |
| `stillwater` | An open fifth that breathes | D drone: major, mixolydian, dorian | 48–60 | None |
| `ember` | Slow warm chords, falling bass | G: major, mixolydian, dorian | 54–66 | None |
| `foundry` | **Industrial.** Distorted bass, wired sequences, struck metal, steam | E: minor, phrygian, locrian | 92–128 | Machine |
| `substation` | **Dark industrial drone.** Electrical hum, distant metal | A drone: minor, phrygian, locrian | 50–72 | Machine, only if pulse is 0.3 or more |

The machine beat is a thud, metal on the backbeat and bursts of steam. Unlike the kit
it never varies inside a phrase. That sameness is the character.

Change the palette:

- **Player:** under **Sound source**, the row of palette buttons below "Live synthesis".
- **Agent:** "play this through the foundry palette". It calls `set_source` with a
  `palette`.
- **Command line:**

```
eddy palette
eddy palette foundry
```

The swap lands on the next phrase line with a two-bar crossfade, and the tempo steps to
the new palette's range. It lasts until you change mode. To keep it, save (next
section).

The other way to change character is to change the **source**: play the mode through
one of your own scores or beds instead of the synth. Same place in the player, or
`set_source`.

## 3. Modes: keeping what you like

A mode is the nine values, a palette, a source and a few behaviors, under a name.

- **Tune a mode:** get it how you like and press **Save to Debug** (or whichever is
  playing). From then on that mode starts there. **Reset** puts a core mode back.
- **Make a new one:** press **Save as new…** and name it. It appears beside the others.
- **Agent:** "save this as Late debugging". It calls `save_mode`.
- **Command line:**

```
eddy save
eddy save "Late debugging" --feel "Debug, but softer"
```

`eddy save` with no name tunes the playing mode. Saving takes the mood as you set it,
not as typing or a fade is currently bending it.

Modes are plain files in `~/.eddy/modes/`, one per mode:

```json
{
  "format": "eddy-mode/1",
  "id": "late-debugging",
  "name": "Late debugging",
  "feel": "Debug, but softer",
  "controls": {
    "energy": 0.3, "density": 0.3, "brightness": 0.25, "tension": 0.2,
    "pulse": 0.3, "space": 0.5, "melody": 0.05, "grit": 0.15, "volume": 0.45
  },
  "palette": "lowlight",
  "source": { "type": "synth" },
  "behavior": { "drift": 0.03, "typingPullback": 0.25, "moments": 0.7, "hooks": false, "even": true },
  "learned": {}
}
```

`source` is `{ "type": "synth" }`, or `{ "type": "score", "id": "..." }`, or
`{ "type": "bed", "id": "..." }`. You can edit these files by hand; restart Eddy
afterwards (`eddy quit`, then start it again), because modes are read when it starts.
Removing a mode in the player moves its file to `~/.eddy/trash/`.

## 4. Behaviors

What a mode does over time, beyond its nine values. Set them in the mode's file, or ask
your agent ("make Write recede more when I type"; it passes `behavior` to `save_mode`).

| Behavior | Range | Default | What it does |
| --- | --- | --- | --- |
| `drift` | 0–0.2 | 0.04 | How far density, brightness, space and melody wander by themselves. 0 holds still |
| `driftMinutes` | minutes | 6 | How long one slow wander takes |
| `fadeMinutes` | minutes | 0 | Above 0: the mode fades to silence over this long, then stops. Wind down uses 45 |
| `typingPullback` | 0–1 | 0.25 | How far the music recedes while you type. Write uses 0.6; Drive 0 |
| `moments` | 0–1 | 0.5 | How audible gestures are. 0 ignores events |
| `voiceClear` | true/false | false | Dips the band speech sits in, for spoken prompts |
| `silence` | 0–1 | 0 | How readily whole bars are left empty. Write uses 0.5 |
| `hooks` | true/false | true | false: never repeat a melodic figure, however high melody goes |
| `even` | true/false | false | true: every melody note at the same strength |

## 5. Feedback

Say what is wrong in your own words and the mode leans that way for good. The change
applies now, and half of it is remembered as the mode's `learned` values (up to ±0.3
per control). Saving the mode bakes them in.

- **Player:** the buttons under **Feedback**.
- **Agent:** just say it. "Too busy." "Still too clean." It calls `log_feedback`.
- **Command line:**

```
eddy feedback "too busy and a bit harsh"
```

| You say something like | Eddy hears | It moves |
| --- | --- | --- |
| busy, cluttered, too much going on | `too_busy` | density and melody down |
| sparse, empty, thin | `too_sparse` | density and melody up |
| bright, harsh, shrill | `too_bright` | brightness down |
| dark, muddy, dull | `too_dark` | brightness up |
| tense, uneasy, ominous | `too_tense` | tension down |
| bland, flat, boring | `too_bland` | tension and melody up |
| too fast, rushed / too slow, sluggish | `too_fast` / `too_slow` | energy |
| too much beat, thumpy / needs a beat | `too_much_beat` / `needs_beat` | pulse |
| distracting, catchy | `distracting` | melody down, density a little |
| echoey, washy / too dry, boxy | `too_echoey` / `too_dry` | space |
| too clean, too polite, dirtier, heavier, more industrial | `too_clean` | grit up |
| abrasive, grating, too distorted, cleaner | `too_abrasive` | grit down, brightness a little |
| too loud / too quiet | `too_loud` / `too_quiet` | volume |
| perfect, love this, keep it | `just_right` | the mode leans toward what is playing |

Every piece of feedback is logged to `~/.eddy/feedback.jsonl` with the mood at the time.

## 6. Recipes

### Darker

Works on any mode and any source.

```
eddy nudge brightness -0.2
eddy nudge tension 0.2
eddy nudge space 0.15
eddy nudge grit 0.15
```

Brightness closes the filters. Tension moves the scale one rung darker at the next
phrase (wait eight bars to hear it). Space puts it in a bigger room. A little grit
roughens the edges without turning it into noise.

### Industrial

The first eight controls can make things dark, but not industrial: there was no
distortion, nothing metallic and no machine rhythm in any palette. Three things were
added for it: the **grit** control, the **foundry** and **substation** palettes, and
three starter modes built from them.

| Starter mode | What it is | Palette | Key values |
| --- | --- | --- | --- |
| **Machine room** | Driving and mechanical: distorted eighth-note bass, four-to-the-bar thud, metal on the backbeat, steam on every sixteenth, no tune | foundry | energy 0.62, pulse 0.85, brightness 0.3, tension 0.6, grit 0.6 |
| **Night shift** | Slow, heavy, dim: a lopsided thud under a clipped pad. Debug, in a factory | foundry | energy 0.3, pulse 0.45, brightness 0.22, tension 0.45, grit 0.45 |
| **Substation** | A low electrical hum in a large dark room, distant metal, no beat | substation | energy 0.2, pulse 0, brightness 0.2, tension 0.55, space 0.75, grit 0.35 |

They are not installed until you ask:

- **Player:** under **Modes**, "Add a starter mode".
- **Command line:**

```
eddy presets
eddy presets add all
eddy mode machine-room
```

- **Agent:** "make it darker and industrial". It can do the same thing by hand: switch
  palette, raise grit, lower brightness, save.

Once added they are your modes: tune them, save over them, remove them.

To push further:

| For | Do |
| --- | --- |
| The darkest harmony | tension 0.67 or more. The scale becomes locrian, and Substation's fifth becomes a tritone |
| More abrasion | grit toward 0.8. Lower volume a little: clipping also evens out dynamics, so quiet passages get louder |
| A bigger, emptier hall | space up, density down |
| No clangs in the foreground | melody 0 |
| A machine that never lets up | pulse 0.7 or more with energy above 0.5 |
| A slow piston instead | pulse between 0.3 and 0.5 |
| Substation with a heartbeat | pulse 0.4: a slow thud arrives under the hum |

### An industrial version of a mode you already use

Keep the mode's mood and behaviors, change what plays it:

```
eddy mode debug
eddy palette foundry
eddy set grit 0.4
eddy nudge brightness -0.1
eddy save "Dark debug" --feel "Debug with the lights off"
```

### Your own stems or bed, dirtier

Grit is applied to the whole mix, so it works on ingested audio as it is:

```
eddy mode harbor
eddy set grit 0.6
eddy nudge brightness -0.2
eddy save "Harbor at night"
```

### Other directions

| For | Do |
| --- | --- |
| Warmer and softer | `ember` or `lowlight`, brightness 0.25–0.35, grit 0 to 0.15, pulse under 0.2 |
| Emptier | density under 0.2, melody under 0.1, and `silence` 0.5 or more in the mode's behaviors |
| More of a tune | melody above 0.5, and `hooks: true` |
| Never a tune | `hooks: false`, melody under 0.1 |
| Never a beat | pulse 0 and save, or a palette with no beat (`paper`, `stillwater`, `ember`) |
| Perfectly still | `drift: 0` |
| A mode that ends | `fadeMinutes`: 20 fades out over twenty minutes and stops |
| Left alone by events | `moments: 0` |

## 7. Your own audio

The README covers ingesting. To change how ingested material *responds*, edit its
manifest in `~/.eddy/library/`. Manifests are read each time the source loads, so
switch away and back to hear a change.

**Scores** (`scores/<id>/score.json`):

| Field | Effect |
| --- | --- |
| `states[].anchor` | Where each state sits in mood space. Use any controls: anchor a state on `tension` or `grit` and that control will switch to it |
| `intensity` | Which controls bring layers in, and how strongly. Default `{ "energy": 1, "density": 1 }` |
| `layers[].intensity` | `[enter, leave]`: where a layer comes in and, if under 1, goes out again |
| `layers[].role` | `melody` layers follow the melody control; `drums` and `pulse` follow pulse |
| `layers[].gain` | Level of one layer |
| `hysteresis` | How far past a border the mood must go before the state changes |
| `transitions` | `layerFadeBars`, `crossfadeBars`, `switchOn` (`bar` or `phrase`), `stingers` |
| `key` | `{ "root": 0–11, "scale": "major" }`. With it, gestures play in tune; without, they are unpitched |

**Beds** (`beds/<id>/bed.json`):

| Field | Effect |
| --- | --- |
| `stretch` | How many times slower than the source it plays. Lower moves faster |
| `scenes` | Regions of the source, each tagged `energy` and `brightness` from 0 to 1. Edit the tags to change which mood picks which scene, or the times to move the cuts |
| `sceneMinutes` | How long before it moves on even if nothing fits better |
| `crossfadeSeconds` | Length of the crossfade between scenes |

## 8. Changing the code

When no setting gets there. Everything below is plain JavaScript with no build step.
Run `npm test` afterwards, and add a dated note to [DECISIONS.md](DECISIONS.md).

**A new palette** is one entry in `web/shared/palettes.js`. It then appears in the
player, the command line and the agent's tools by itself.

```js
slagheap: {
  id: 'slagheap',
  name: 'Slagheap',
  about: 'One line the player and agents will show.',
  root: 50,                                  // MIDI note of home. Pads sit around it, bass below
  ladder: ['phrygian', 'locrian'],           // scales, settled to tense; tension walks down the list
  tempo: [70, 96],                           // slowest and fastest; energy moves between them
  barsPerChord: 4,
  progressions: [[0, 1], [0, 5, 0, 6]],      // chord roots as scale degrees, 0 = home
  voices: { pad: 'furnace', bass: 'grind', arp: null, lead: 'metal' },   // null = that part is absent
  perc: 'machine',                           // 'kit', 'ticks', 'machine' or null
  // drone: true,                            // hold an open fifth instead of changing chords
},
```

Scales available: `major`, `lydian`, `mixolydian`, `dorian`, `aeolian`, `phrygian`,
`locrian` (`web/shared/music.js`).

**A new voice** is a function in `web/engine/voices.js` taking `(dest, n)`, where `n`
is `{ midi, time, dur, vel, tone }`. Build a few Web Audio nodes, connect them to
`dest`, and end with `finish(sources, lastNode, endTime)` so it cleans up after itself.
`shaper(ctx, drive)` gives a clipper for distorted voices. Add its level to `MIX` in
`web/engine/sources.js`, and to `isDry` if it should stay out of the reverb. Then name
it in a palette.

The voices that exist: `pad`, `soft`, `air`, `drone`, `keys`, `pluck`, `mallet`,
`glass`, `bass`, `sub`, `kick`, `hat`, `rim`, `tick`, and the industrial set `furnace`,
`hum`, `grind`, `wire`, `metal`, `thud`, `clank`, `hiss`.

**Other places:**

| To change | Edit |
| --- | --- |
| What a control does to the notes (the thresholds in section 1) | `web/shared/composer.js` |
| What a control does to the mix: volume curve, brightness filter, reverb, grit | `tick()` and `gritGains()` in `web/engine/engine.js` |
| A percussion style | The `Percussion` block of `composeBar` in `web/shared/composer.js` |
| A core mode's shipped values | `CORE_MODES` in `src/modes.js` |
| The starter modes | `src/presets.js` |
| What a feedback phrase means | `src/feedback.js` |
| A gesture | `web/engine/gestures.js` |

The sound was built by measurement, not by ear. [LISTENING.md](LISTENING.md) is the
check to run after any change to how things sound.

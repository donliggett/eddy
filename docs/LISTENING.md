# Listening check

Tests measure levels, timing and which notes are played, but not whether it sounds
right. This is a listening pass for that; it takes about fifteen minutes, and is worth
making after changing voices, palettes or the mix.

## Setup

```
npm run demo
```

```
npm start
```

Open http://127.0.0.1:3339/ with headphones or decent speakers and press
**Start listening**.

## The six questions

**1. Does each mode feel like its one-line description?**

| Mode | Listen for |
| --- | --- |
| Drive | A beat you could drive to. Nothing in the 1 to 4 kHz range that would mask a spoken direction. |
| Debug | Could you forget it is on? Nothing that repeats enough to hum along to. |
| Write | Real gaps. Does a bar of near-silence feel intended, not broken? |
| Focus | Does it stay still? Is the slow beating in the drone pleasant or seasick? |
| Wind down | Warm, not muddy. (To hear the fade quickly, save the mode with `fadeMinutes` set to 2.) |

**2. Does a change feel like a fader move, not a skip?**

- In Debug, drag Brightness from one end to the other and let go. The fill should
  start moving on the next bar and take two bars.
- Switch Debug to Drive. The mood eases from the next bar; the sound changes on the
  next phrase line with a two-bar crossfade, and the tempo steps under it. Is the tempo
  step acceptable, or does it need a different treatment?
- Switch Drive to Focus. Does the beat stopping feel like an ending or like a cut?

**3. Are moments gestures, not alerts?**

- In Debug, press **tests passed**. It should be a quiet resolve in key, on the beat.
- Press **tests failed**. It must not sound like a buzzer or a scolding.
- In Focus, the same buttons should be barely there.
- In Harbor and Glasshouse the key is known (D), so gestures are pitched. Ingest
  something without a key and check the unpitched fallback (a breath of noise).

**4. Do the ingested sources hold up?**

- **Harbor** (stems): raise Energy past about 0.45. A riser plays, then the state
  changes from calm to flow on a phrase line. Lower Melody to zero: the lead stems
  should leave. Lower Pulse: the drums and the pulse stem should leave.
- **Lantern** (MIDI): the same controls bring tracks in and out.
- **Glasshouse** (bed): it should be a slow, shifting texture with no audible grain
  rhythm. Raise Energy and Brightness and wait: it crossfades to the brighter scene
  over about forty seconds. Listen for clicks, pumping or a flutter from the grains.

**5. Does it get out of the way?**

- In Write, press **Typing now** in "What Eddy knows". Within a bar the music should
  recede; half a minute later it should fill back in, slightly fuller than before.
- Press **Duck**. The level should drop at once and return after eight seconds.

**6. Do the industrial sounds earn the name?**

Add the starter modes first (`eddy presets add all`, or the buttons under Modes).

- **Machine room:** is it a machine, or a drum kit with distortion? The thud, the metal
  on the backbeat and the steam should feel bolted together. Is the bass menacing or
  just loud? Does the struck-metal voice clang, or does it sound like a bell?
- **Night shift:** the thud falls on beat 1 and just before beat 4. Lopsided on
  purpose; check it reads as a piston and not as a mistake.
- **Substation:** the hum should feel like a room, not a test tone. Raise Tension past
  0.67 and wait a phrase: the fifth becomes a tritone. Unsettling is right; unbearable
  is not.
- **Grit**, on Drive: sweep it from 0 to 1. Loudness should hold roughly steady while
  the surface roughens. Is the lower half useful warmth? Is the top usable at all?
- **Grit on your own audio:** play Harbor or Glasshouse with grit at 0.6 and brightness
  low. Listen for aliasing fizz that the brightness filter does not hide.
- Any mode through `foundry` (Sound source, palette buttons): does Debug in the foundry
  still work as Debug?

## Where to adjust

| What | Where |
| --- | --- |
| A voice's tone, envelope or level | `web/engine/voices.js` |
| How loud each voice sits in the synth mix | `MIX` in `web/engine/sources.js` |
| What a mode's default mood is | `CORE_MODES` in `src/modes.js` |
| Scales, tempos, chord progressions | `web/shared/palettes.js` |
| How controls turn into notes | `web/shared/composer.js` (then run `npm test`) |
| Master level, brightness curve, reverb | `tick()` in `web/engine/engine.js` |
| How hard grit drives and how loud it returns | `gritGains()` in `web/engine/engine.js` |
| The machine beat | the `machine` branch of `composeBar` in `web/shared/composer.js` |
| The starter modes' values | `src/presets.js` |
| Grain length, overlap, octave layers | `BedSource.tick()` in `web/engine/sources.js` |
| The gestures | `web/engine/gestures.js` |

## Record what you find

Add a dated entry to [DECISIONS.md](DECISIONS.md) for anything you change because of
how it sounded, so the reason survives.

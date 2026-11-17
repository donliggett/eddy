// Sound palettes for the live generator. A mode names one.
//
// root          MIDI note of the home pitch (pads sit around it, bass an octave below)
// ladder        scales from settled to tense; the tension control climbs it one rung per phrase
// tempo         [slowest, fastest]; the energy control moves between them
// barsPerChord  how long each chord is held
// progressions  chord roots as scale degrees (0 = home); one is chosen per phrase
// voices        which synth voice plays each part (null = the part is absent)
// perc          'kit' (kick, hat, rim), 'ticks' (soft clicks only), 'machine' (thud,
//               clank, hiss: the same every bar) or null
// drone         true: hold an open fifth instead of changing chords
//
// The first five roots are neighbors on purpose (their scales share six or seven
// notes), so a change between the core modes sounds like a turn, not a cut. The two
// industrial palettes sit lower and darker and are meant to sound like another place.

export const PALETTES = {
  motorik: {
    id: 'motorik',
    name: 'Motorik',
    about: 'Plucked sequences, round bass and a soft kit. Built to keep moving.',
    root: 50,
    ladder: ['mixolydian', 'dorian', 'aeolian'],
    tempo: [98, 120],
    barsPerChord: 2,
    progressions: [[0, 0, 6, 3], [0, 3, 0, 6], [0, 4, 3, 3]],
    voices: { pad: 'pad', bass: 'bass', arp: 'pluck', lead: 'pluck' },
    perc: 'kit',
  },
  lowlight: {
    id: 'lowlight',
    name: 'Lowlight',
    about: 'Soft pads, a sub and quiet clicks. Even, with nothing that asks to be noticed.',
    root: 52,
    ladder: ['dorian', 'aeolian', 'phrygian'],
    tempo: [72, 90],
    barsPerChord: 4,
    progressions: [[0, 3], [0, 6], [0, 2, 3, 0]],
    voices: { pad: 'soft', bass: 'sub', arp: 'mallet', lead: 'glass' },
    perc: 'ticks',
  },
  paper: {
    id: 'paper',
    name: 'Paper',
    about: 'Felted keys in a large room, over air. Leaves gaps.',
    root: 55,
    ladder: ['lydian', 'major', 'mixolydian'],
    tempo: [54, 70],
    barsPerChord: 4,
    progressions: [[0, 4], [0, 1], [0, 5, 3, 4]],
    voices: { pad: 'air', bass: 'sub', arp: null, lead: 'keys' },
    perc: null,
  },
  stillwater: {
    id: 'stillwater',
    name: 'Stillwater',
    about: 'An open fifth that breathes. Nearly nothing happens, slowly.',
    root: 50,
    ladder: ['major', 'mixolydian', 'dorian'],
    tempo: [48, 60],
    barsPerChord: 8,
    progressions: [[0]],
    voices: { pad: 'drone', bass: null, arp: null, lead: 'glass' },
    perc: null,
    drone: true,
  },
  ember: {
    id: 'ember',
    name: 'Ember',
    about: 'Warm, slow chords with a falling bass. Meant to fade.',
    root: 55,
    ladder: ['major', 'mixolydian', 'dorian'],
    tempo: [54, 66],
    barsPerChord: 2,
    progressions: [[0, 4, 5, 3], [0, 5, 3, 4], [3, 0, 4, 5]],
    voices: { pad: 'pad', bass: 'sub', arp: 'glass', lead: 'keys' },
    perc: null,
  },
  foundry: {
    id: 'foundry',
    name: 'Foundry',
    about: 'Industrial: distorted bass, wired sequences, metal and steam on a machine pulse.',
    root: 52,
    ladder: ['aeolian', 'phrygian', 'locrian'],
    tempo: [92, 128],
    barsPerChord: 2,
    progressions: [[0, 0, 1, 0], [0, 0, 5, 6], [0, 3, 0, 1]],
    voices: { pad: 'furnace', bass: 'grind', arp: 'wire', lead: 'metal' },
    perc: 'machine',
  },
  substation: {
    id: 'substation',
    name: 'Substation',
    about: 'Dark industrial drone: a low electrical hum, distant metal, a slow thud if you ask for pulse.',
    root: 45,
    ladder: ['aeolian', 'phrygian', 'locrian'],
    tempo: [50, 72],
    barsPerChord: 8,
    progressions: [[0]],
    voices: { pad: 'hum', bass: null, arp: null, lead: 'metal' },
    perc: 'machine',
    drone: true,
  },
};

export const PALETTE_IDS = Object.keys(PALETTES);

export const paletteOf = (id) => PALETTES[id] || PALETTES.lowlight;

export function tempoFor(palette, energy) {
  const [slow, fast] = palette.tempo;
  return slow + (fast - slow) * Math.min(1, Math.max(0, energy));
}

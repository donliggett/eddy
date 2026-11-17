// The composer: mood controls in, one bar of notes out.
//
// Pure and seeded. It never touches audio or a clock, so tests can check what each
// mode actually plays. The engine calls composeBar once per bar, at the bar line, with
// the mood as it stands at that moment. That is why a change of mood is heard from the
// next bar and never in the middle of one.
//
// An event is { voice, step, len, midi, vel }: `step` and `len` are in sixteenths of a
// bar, `vel` is 0..1. Percussion voices have no midi.

import { mulberry32, pick, pickWeighted } from './rng.js';
import { chordDegrees, chordName, degreeToMidi, euclid, foldInto, mod12, pentatonicOf, voiceLead } from './music.js';
import { tempoFor } from './palettes.js';

export const PHRASE_BARS = 8;

const BASS_PATTERNS = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 12, 0, 0, 0, 12, 0],
  [0, 0, 0, 12, 0, 0, 7, 12],
  [0, 12, 0, 12, 0, 12, 0, 12],
];

const ARP_ORDERS = ['up', 'updown', 'skip'];

export function createComposer(seed = 1) {
  return {
    random: mulberry32(seed),
    paletteId: null,
    rung: 0,          // position on the palette's scale ladder
    scale: null,
    progression: null,
    progressionIndex: -1,
    voicing: null,
    motif: null,
    line: 4,          // where the melody is, as a pentatonic degree above the root
    bassPattern: BASS_PATTERNS[0],
    arpOrder: 'up',
    arpRotation: 0,
  };
}

function startPhrase(state, palette, c, behavior) {
  const random = state.random;
  // Tension climbs or descends the scale ladder one rung per phrase.
  const ladder = palette.ladder;
  const wanted = Math.min(ladder.length - 1, Math.floor(c.tension * ladder.length));
  if (state.paletteId !== palette.id) state.rung = wanted;
  else state.rung += Math.sign(wanted - state.rung);
  state.scale = ladder[state.rung];

  if (palette.progressions.length > 1) {
    let index = Math.floor(random() * palette.progressions.length);
    if (index === state.progressionIndex) index = (index + 1) % palette.progressions.length;
    state.progressionIndex = index;
  } else {
    state.progressionIndex = 0;
  }
  state.progression = palette.progressions[state.progressionIndex];

  state.bassPattern = c.energy < 0.6 ? BASS_PATTERNS[0] : pick(random, BASS_PATTERNS);
  state.arpOrder = pick(random, ARP_ORDERS);
  state.arpRotation = Math.floor(random() * 4);
  // A machine repeats itself exactly: its extra hits are fixed for the whole phrase.
  if (palette.perc === 'machine') {
    state.machine = euclid(3 + Math.floor(random() * 3), 16, Math.floor(random() * 16)).filter((step) => step % 4 !== 0);
  }

  // A motif is what makes a line hooky: a rhythm and contour that comes back.
  // Only write one when melody is asked for, and never if the mode forbids hooks.
  if (c.melody > 0.5 && behavior.hooks !== false) {
    const count = 3 + Math.floor(random() * 3);
    const slots = new Set([0]);
    while (slots.size < count) slots.add(Math.floor(random() * 8));
    const contour = [0];
    for (let i = 1; i < count; i++) contour.push(contour[i - 1] + pick(random, [-2, -1, 1, 1, 2]));
    state.motif = { slots: [...slots].sort((a, b) => a - b), contour };
  } else {
    state.motif = null;
  }
  if (state.paletteId !== palette.id) {
    state.voicing = null;
    state.line = 4;
  }
  state.paletteId = palette.id;
}

/**
 * Compose bar number `bar` (counted from when this source started).
 * Returns { events, info }, where info describes the harmony for displays and gestures.
 */
export function composeBar(state, { bar, controls: c, palette, behavior = {} }) {
  const random = state.random;
  const phraseBar = bar % PHRASE_BARS;
  if (phraseBar === 0 || state.paletteId !== palette.id || !state.progression) {
    startPhrase(state, palette, c, behavior);
  }

  const events = [];
  const voices = palette.voices;
  const scale = state.scale;
  const span = palette.barsPerChord;
  const chordIndex = Math.floor(phraseBar / span) % state.progression.length;
  const degree = state.progression[chordIndex];
  const change = phraseBar % span === 0;
  const tones = chordDegrees(degree, c.tension, c.density > 0.6);
  const pcs = tones.map((d) => mod12(degreeToMidi(palette.root, scale, d)));
  const chordRoot = degreeToMidi(palette.root, scale, degree);

  // Rests. A mode that allows silence gets whole bars with nothing in the foreground,
  // and sometimes lets the pad drop out for a chord as well.
  const silence = behavior.silence || 0;
  const quietBar = silence > 0 && random() < silence * (1 - c.density) * (1 - c.energy);
  const padRests = silence > 0 && change && random() < silence * 0.5 * (1 - c.density);
  if (change) state.padResting = padRests;

  // ---- Pad -------------------------------------------------------------------------
  if (voices.pad && change && !state.padResting) {
    const length = span * 16;
    const level = 0.5 + 0.3 * c.energy;
    if (palette.drone) {
      // An open fifth, widened by density. No thirds until there is room for them.
      // The fifth is the scale's own, so the darkest scale gives a tritone instead.
      const stack = [palette.root - 12, palette.root, degreeToMidi(palette.root, scale, 4), palette.root + 12];
      if (c.density > 0.35) stack.push(degreeToMidi(palette.root + 12, scale, 2));
      if (c.density > 0.6) stack.push(degreeToMidi(palette.root + 12, scale, 8));
      if (c.tension > 0.6) stack.push(degreeToMidi(palette.root + 12, scale, 6));
      stack.forEach((midi, i) => {
        events.push({ voice: voices.pad, step: 0, len: length, midi, vel: level * (i < 2 ? 1 : 0.7) });
      });
      state.voicing = stack;
    } else {
      const count = 2 + Math.round(c.density * 3);
      const center = palette.root + 12 + Math.round(c.brightness * 5);
      state.voicing = voiceLead(state.voicing, pcs, center, count);
      for (const midi of state.voicing) {
        events.push({ voice: voices.pad, step: 0, len: length, midi, vel: level });
      }
    }
  }

  // ---- Bass ------------------------------------------------------------------------
  if (voices.bass && c.density > 0.1) {
    const root = foldInto(chordRoot, 33);
    // The chord's own fifth: flat on a diminished chord, so the bass stays in the scale.
    const fifth = degreeToMidi(palette.root, scale, degree + 4) - chordRoot;
    if (c.pulse < 0.2) {
      if (change && !state.padResting) events.push({ voice: voices.bass, step: 0, len: span * 16, midi: root, vel: 0.55 });
    } else if (c.pulse < 0.55) {
      events.push({ voice: voices.bass, step: 0, len: 7, midi: root, vel: 0.62 });
      events.push({ voice: voices.bass, step: 8, len: 7, midi: root, vel: 0.5 });
    } else {
      for (let i = 0; i < 8; i++) {
        events.push({
          voice: voices.bass,
          step: i * 2,
          len: 1.7,
          midi: root + (state.bassPattern[i] === 7 ? fifth : state.bassPattern[i]),
          vel: (i % 2 === 0 ? 0.74 : 0.56) * (0.8 + 0.2 * c.energy),
        });
      }
    }
  }

  // ---- Percussion ------------------------------------------------------------------
  if (palette.perc === 'kit' && c.pulse >= 0.3) {
    const force = 0.5 + 0.4 * c.energy;
    if (c.pulse >= 0.5) {
      for (const step of [0, 4, 8, 12]) events.push({ voice: 'kick', step, len: 2, vel: force });
    } else {
      events.push({ voice: 'kick', step: 0, len: 2, vel: force * 0.7 });
      events.push({ voice: 'kick', step: 8, len: 2, vel: force * 0.55 });
    }
    if (c.pulse >= 0.4) {
      const busy = c.pulse >= 0.7 && c.energy >= 0.55;
      for (let step = 0; step < 16; step++) {
        const offbeat = step % 4 === 2;
        const onbeat = step % 4 === 0;
        if (offbeat) events.push({ voice: 'hat', step, len: 1, vel: 0.36 + 0.2 * c.pulse });
        else if (busy && onbeat) events.push({ voice: 'hat', step, len: 1, vel: 0.22 });
        else if (busy && !onbeat && random() < c.density * 0.5) events.push({ voice: 'hat', step, len: 1, vel: 0.14 });
      }
    }
    if (c.pulse >= 0.6 && c.energy >= 0.6) {
      events.push({ voice: 'rim', step: 4, len: 1, vel: 0.4 });
      events.push({ voice: 'rim', step: 12, len: 1, vel: 0.4 });
    }
  } else if (palette.perc === 'machine' && c.pulse >= 0.3) {
    const force = 0.55 + 0.4 * c.energy;
    // A heavy thud: lopsided while the pulse is loose, four to the bar once it is not.
    for (const step of c.pulse >= 0.5 ? [0, 4, 8, 12] : [0, 10]) {
      events.push({ voice: 'thud', step, len: 2, vel: force * (step === 0 ? 1 : 0.85) });
    }
    if (c.pulse >= 0.5 && c.energy >= 0.6) events.push({ voice: 'thud', step: 14, len: 1, vel: force * 0.6 });
    if (c.pulse >= 0.4) {
      // Metal on the backbeat and steam between. No variation: that is the character.
      for (const step of [4, 12]) events.push({ voice: 'clank', step, len: 2, vel: 0.5 + 0.2 * c.energy });
      const busy = c.pulse >= 0.7 && c.energy >= 0.5;
      for (let step = 0; step < 16; step++) {
        if (busy) events.push({ voice: 'hiss', step, len: 1, vel: step % 4 === 2 ? 0.4 : step % 2 === 0 ? 0.22 : 0.14 });
        else if (step % 4 === 2) events.push({ voice: 'hiss', step, len: 1, vel: 0.34 });
      }
      if (c.density > 0.45) {
        for (const step of state.machine || []) events.push({ voice: 'clank', step, len: 1, vel: 0.2 + 0.15 * c.density });
      }
    }
  } else if (palette.perc === 'ticks' && c.pulse >= 0.2) {
    for (const step of [0, 4, 8, 12]) {
      events.push({ voice: 'tick', step, len: 1, vel: (step === 0 ? 0.34 : 0.26) + 0.2 * c.pulse });
    }
    if (c.pulse > 0.5) {
      for (const step of [2, 6, 10, 14]) events.push({ voice: 'tick', step, len: 1, vel: 0.14 + 0.1 * c.pulse });
    }
  }

  // ---- Arpeggio / pulse notes ------------------------------------------------------
  const presence = c.density * (0.35 + 0.65 * c.pulse);
  if (voices.arp && presence > 0.12 && !quietBar) {
    const grid = c.energy > 0.6 ? 16 : 8;
    const stepSize = 16 / grid;
    const hits = Math.max(1, Math.min(grid, Math.round(presence * grid * 0.8)));
    const slots = euclid(hits, grid, state.arpRotation);
    const base = palette.root + 12 + (c.brightness > 0.7 ? 12 : 0);
    const ladder = [];
    for (const d of tones) ladder.push(degreeToMidi(base, scale, d));
    ladder.push(ladder[0] + 12);
    const sequence = state.arpOrder === 'updown' ? [...ladder, ...ladder.slice(1, -1).reverse()]
      : state.arpOrder === 'skip' ? ladder.map((_, i) => ladder[(i * 2) % ladder.length])
      : ladder;
    slots.forEach((slot, i) => {
      const onBeat = (slot * stepSize) % 4 === 0;
      // Keep the figure inside two octaves however high the chord sits in the scale.
      let midi = sequence[(i + bar) % sequence.length];
      while (midi > base + 19) midi -= 12;
      events.push({
        voice: voices.arp,
        step: slot * stepSize,
        len: stepSize * (0.5 + 0.8 * c.space),
        midi,
        vel: (onBeat ? 0.55 : 0.4) * (0.7 + 0.3 * c.energy),
      });
    });
  }

  // ---- Melody ----------------------------------------------------------------------
  if (voices.lead && c.melody > 0.04 && !quietBar) {
    const pent = pentatonicOf(scale);
    const base = palette.root + 12;
    const midiOf = (d) => degreeToMidi(base, pent, d);
    const nearChordTone = (d) => {
      for (const offset of [0, 1, -1, 2, -2]) {
        if (pcs.includes(mod12(midiOf(d + offset)))) return d + offset;
      }
      return d;
    };
    const clampLine = (d) => Math.max(-2, Math.min(9, d));

    let slots;
    let degrees;
    const useMotif = state.motif && phraseBar % 2 === 0 && phraseBar < 6;
    if (useMotif) {
      slots = state.motif.slots;
      const start = nearChordTone(clampLine(state.line));
      degrees = state.motif.contour.map((step) => clampLine(start + step));
    } else {
      const expected = c.melody * (0.6 + 3.2 * c.density + 1.6 * c.energy);
      const count = Math.min(8, Math.floor(expected) + (random() < expected % 1 ? 1 : 0));
      const weights = [3, 1, 2, 1, 2.5, 1, 2, 1];
      const chosen = new Set();
      for (let i = 0; i < count; i++) {
        const index = pickWeighted(random, weights);
        chosen.add(index);
        weights[index] = 0;
      }
      slots = [...chosen].sort((a, b) => a - b);
      degrees = [];
      let d = state.line;
      slots.forEach((slot, i) => {
        // Wander by step, leaning back toward the middle of the register.
        const pull = d > 6 ? -1 : d < 1 ? 1 : 0;
        d = clampLine(d + pick(random, [-2, -1, -1, 0, 1, 1, 2]) + pull);
        if (i === 0 || slot % 4 === 0) d = nearChordTone(d);
        degrees.push(d);
      });
    }
    const even = behavior.even === true;
    slots.forEach((slot, i) => {
      const next = i + 1 < slots.length ? slots[i + 1] : 8 + (slots[0] || 0);
      const gap = (next - slot) * 2;
      events.push({
        voice: voices.lead,
        step: slot * 2,
        len: Math.min(12, gap * (0.7 + 0.5 * c.space)),
        midi: midiOf(degrees[i]),
        vel: (0.45 + 0.3 * c.energy) * (even ? 1 : 0.85 + 0.3 * random()),
      });
    });
    if (degrees.length) state.line = degrees[degrees.length - 1];
  }

  return {
    events,
    info: {
      scale,
      root: palette.root,
      degree,
      chordRoot,
      pcs,
      chord: palette.drone
        ? `${chordName(mod12(palette.root), [mod12(palette.root), mod12(palette.root + 7)])}${scale === 'locrian' ? '♭5' : '5'}`
        : chordName(mod12(chordRoot), pcs),
      tempo: tempoFor(palette, c.energy),
      quiet: quietBar,
    },
  };
}

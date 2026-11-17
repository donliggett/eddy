// Just enough music theory for the live generator: scales, chords, voicings, rhythm.
// Pure functions over MIDI note numbers and scale degrees.

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  majorPent: [0, 2, 4, 7, 9],
  minorPent: [0, 3, 5, 7, 10],
  locrianPent: [0, 3, 5, 6, 10],
};

const MINORISH = new Set(['dorian', 'aeolian', 'phrygian', 'minorPent']);

/** The five-note scale that sits inside a seven-note one: safe notes for a wandering line. */
export const pentatonicOf = (scale) => (scale === 'locrian' ? 'locrianPent' : MINORISH.has(scale) ? 'minorPent' : 'majorPent');

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export const mod12 = (n) => ((n % 12) + 12) % 12;

export const noteName = (midi) => NOTE_NAMES[mod12(midi)];

/** MIDI note for a scale degree (0 = root; degrees past the top wrap up an octave). */
export function degreeToMidi(root, scale, degree) {
  const steps = SCALES[scale];
  const n = steps.length;
  const octave = Math.floor(degree / n);
  return root + octave * 12 + steps[((degree % n) + n) % n];
}

/**
 * Scale degrees of the chord on `degree`, colored by tension:
 * settled triads, then sevenths, then suspended and clustered shapes that do not resolve.
 */
export function chordDegrees(degree, tension, rich = false) {
  if (tension >= 0.8) return [degree, degree + 1, degree + 4, degree + 6];
  if (tension >= 0.6) return [degree, degree + 3, degree + 4, degree + 6];
  if (tension >= 0.3) return [degree, degree + 2, degree + 4, degree + 6];
  return rich ? [degree, degree + 2, degree + 4, degree + 8] : [degree, degree + 2, degree + 4];
}

/** A short name for a chord given its root pitch class and its pitch classes. */
export function chordName(rootPc, pcs) {
  const has = (interval) => pcs.includes(mod12(rootPc + interval));
  let quality = '';
  if (has(4)) quality = '';
  else if (has(3)) quality = 'm';
  else if (has(5)) quality = 'sus4';
  else if (has(2)) quality = 'sus2';
  let seventh = '';
  if (has(11)) seventh = 'maj7';
  else if (has(10)) seventh = '7';
  if (quality.startsWith('sus')) return NOTE_NAMES[rootPc] + (seventh === '7' ? '7' : '') + quality;
  return NOTE_NAMES[rootPc] + quality + seventh;
}

/**
 * Choose `count` notes of the chord near `center`, moving as little as possible from
 * the previous voicing. Returns ascending MIDI notes.
 */
export function voiceLead(previous, pcs, center, count) {
  const pool = [];
  for (let midi = center - 10; midi <= center + 14; midi++) {
    if (pcs.includes(mod12(midi))) pool.push(midi);
  }
  const used = new Set();
  const chosen = [];
  const take = (score) => {
    let best = null;
    let bestScore = Infinity;
    for (const midi of pool) {
      if (used.has(midi)) continue;
      const s = score(midi);
      if (s < bestScore) {
        bestScore = s;
        best = midi;
      }
    }
    if (best !== null) {
      used.add(best);
      chosen.push(best);
    }
    return best;
  };
  if (previous && previous.length) {
    for (const voice of previous.slice(0, count)) take((midi) => Math.abs(midi - voice));
  }
  while (chosen.length < count) {
    const covered = new Set(chosen.map(mod12));
    const got = take((midi) => Math.abs(midi - center) + (covered.has(mod12(midi)) ? 12 : 0));
    if (got === null) break;
  }
  return chosen.sort((a, b) => a - b);
}

/** Move a note by octaves into [low, low + 12). */
export function foldInto(midi, low) {
  return low + mod12(midi - low);
}

/** Euclidean rhythm: `hits` spread as evenly as possible over `slots`. Returns slot indices. */
export function euclid(hits, slots, rotation = 0) {
  const out = [];
  if (hits <= 0) return out;
  const n = Math.min(hits, slots);
  for (let i = 0; i < n; i++) out.push((Math.floor((i * slots) / n) + rotation) % slots);
  return [...new Set(out)].sort((a, b) => a - b);
}

// Krumhansl-Kessler key profiles.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a, b) {
  const meanA = a.reduce((s, x) => s + x, 0) / a.length;
  const meanB = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - meanA) * (b[i] - meanB);
    da += (a[i] - meanA) ** 2;
    db += (b[i] - meanB) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/**
 * Guess a key from how much of each pitch class sounds (12 weights).
 * Returns { root: 0..11, scale: 'major' | 'aeolian' } or null if there is nothing to go on.
 */
export function estimateKey(histogram) {
  if (!histogram || histogram.every((x) => !x)) return null;
  let best = null;
  for (let root = 0; root < 12; root++) {
    const rotated = histogram.map((_, i) => histogram[(i + root) % 12]);
    for (const [scale, profile] of [['major', MAJOR_PROFILE], ['aeolian', MINOR_PROFILE]]) {
      const score = correlate(rotated, profile);
      if (!best || score > best.score) best = { root, scale, score };
    }
  }
  return { root: best.root, scale: best.scale };
}

/** Parse "D", "F#:minor", "Bb dorian" into { root, scale }. Returns null if unreadable. */
export function parseKey(text) {
  if (!text || typeof text !== 'string') return null;
  const match = /^\s*([A-Ga-g])([#♯b♭]?)\s*[:\s]?\s*([A-Za-z]*)\s*$/.exec(text);
  if (!match) return null;
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase()];
  const accidental = match[2] === '#' || match[2] === '♯' ? 1 : match[2] ? -1 : 0;
  let scale = (match[3] || 'major').toLowerCase();
  if (scale === 'minor' || scale === 'min' || scale === 'm') scale = 'aeolian';
  if (scale === 'maj') scale = 'major';
  if (!SCALES[scale] || scale.endsWith('Pent')) return null;
  return { root: mod12(base + accidental), scale };
}

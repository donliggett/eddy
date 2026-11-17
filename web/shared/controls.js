// The mood controls: the whole vocabulary an agent uses to steer Eddy.
// Shared by the server (validation) and the player (faders, engine).

export const CONTROLS = ['energy', 'density', 'brightness', 'tension', 'pulse', 'space', 'melody', 'grit', 'volume'];

export const CONTROL_INFO = {
  energy: { label: 'Energy', low: 'still', high: 'driving', about: 'Tempo and force: how hard the music pushes.' },
  density: { label: 'Density', low: 'thin', high: 'full', about: 'How many things sound at once.' },
  brightness: { label: 'Brightness', low: 'dark', high: 'bright', about: 'Tone color, from closed and warm to open and airy.' },
  tension: { label: 'Tension', low: 'settled', high: 'uneasy', about: 'Harmonic pull, from consonant to unresolved.' },
  pulse: { label: 'Pulse', low: 'floating', high: 'steady', about: 'How clearly a beat is marked.' },
  space: { label: 'Space', low: 'close', high: 'vast', about: 'Reverb, long tails and room for silence.' },
  melody: { label: 'Melody', low: 'none', high: 'tuneful', about: 'How much foreground line there is to follow.' },
  grit: { label: 'Grit', low: 'clean', high: 'abrasive', about: 'Saturation and dirt: how rough the surface is. Works on any source.' },
  volume: { label: 'Volume', low: 'silent', high: 'full', about: 'Overall level.' },
};

export const DEFAULT_MOOD = {
  energy: 0.3, density: 0.3, brightness: 0.4, tension: 0.15, pulse: 0.2, space: 0.5, melody: 0.15, grit: 0, volume: 0.55,
};

// What "a bit", "clearly" and "a lot" mean as a nudge.
export const NUDGE_SIZES = { bit: 0.08, clear: 0.15, lot: 0.3 };

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

const round3 = (x) => Math.round(x * 1000) / 1000;

/** A full mood with every control present, clamped to 0..1. Unknown keys are dropped. */
export function fullMood(values = {}, base = DEFAULT_MOOD) {
  const mood = {};
  for (const name of CONTROLS) {
    // A mood saved before a control existed simply gets that control's default.
    const value = Number.isFinite(values[name]) ? values[name] : Number.isFinite(base[name]) ? base[name] : DEFAULT_MOOD[name];
    mood[name] = round3(clamp01(value));
  }
  return mood;
}

/** mood + offsets, clamped. Offsets may be partial. */
export function applyOffsets(mood, ...offsetSets) {
  const result = {};
  for (const name of CONTROLS) {
    let value = mood[name];
    for (const offsets of offsetSets) if (offsets && Number.isFinite(offsets[name])) value += offsets[name];
    result[name] = round3(clamp01(value));
  }
  return result;
}

/** Add several partial offset sets together. */
export function sumOffsets(...offsetSets) {
  const total = {};
  for (const offsets of offsetSets) {
    if (!offsets) continue;
    for (const name of CONTROLS) {
      if (Number.isFinite(offsets[name]) && offsets[name] !== 0) total[name] = round3((total[name] || 0) + offsets[name]);
    }
  }
  return total;
}

/** Largest absolute difference between two (partial) control sets. */
export function moodDistance(a = {}, b = {}) {
  let worst = 0;
  for (const name of CONTROLS) worst = Math.max(worst, Math.abs((a[name] || 0) - (b[name] || 0)));
  return worst;
}

// Adaptive scores: which state plays, and how loud each layer is.
//
// A score is stems grouped into states. Each state has an anchor, a point in mood
// space; the mood belongs to the nearest anchor, with hysteresis so a value hovering on
// a border does not flap. Inside a state, an intensity reading
// of the mood brings layers in and out, and a layer's role lets the melody and pulse
// controls ride it directly.
//
// Pure: the player applies what these functions decide, on bar and phrase lines.

import { CONTROLS, clamp01 } from './controls.js';

export const SCORE_FORMAT = 'eddy-score/1';

export const ROLES = ['pad', 'texture', 'bass', 'keys', 'pulse', 'drums', 'melody'];

// Where a layer enters if its file name gives no intensity.
export const ROLE_ENTRY = { pad: 0, texture: 0.1, bass: 0.25, keys: 0.35, pulse: 0.45, melody: 0.5, drums: 0.55 };

const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** Fill defaults and check a score manifest. Throws an Error that says what is wrong. */
export function normalizeScore(input) {
  if (!input || typeof input !== 'object') throw new Error('score must be an object');
  if (input.format && input.format !== SCORE_FORMAT) throw new Error(`score.format must be "${SCORE_FORMAT}"`);
  const score = {
    format: SCORE_FORMAT,
    id: input.id,
    name: String(input.name || input.id || 'Untitled score'),
    tempo: Number(input.tempo) || 100,
    meter: Number(input.meter) || 4,
    phraseBars: Number(input.phraseBars) || 4,
    loopBars: Number(input.loopBars) || 4,
    key: input.key || null,
    hysteresis: Number.isFinite(input.hysteresis) ? input.hysteresis : 0.06,
    intensity: {},
    states: [],
    layers: [],
    transitions: {
      layerFadeBars: 1,
      crossfadeBars: 2,
      switchOn: 'phrase',
      stingers: [],
      ...(input.transitions || {}),
    },
    midi: input.midi || null,
  };
  if (!(score.tempo >= 20 && score.tempo <= 300)) throw new Error('score.tempo must be between 20 and 300');
  if (!['bar', 'phrase'].includes(score.transitions.switchOn)) throw new Error('score.transitions.switchOn must be "bar" or "phrase"');

  const weights = input.intensity && Object.keys(input.intensity).length ? input.intensity : { energy: 1, density: 1 };
  for (const [name, weight] of Object.entries(weights)) {
    if (!CONTROLS.includes(name)) throw new Error(`score.intensity.${name} is not a mood control`);
    score.intensity[name] = Number(weight) || 0;
  }

  const states = Array.isArray(input.states) && input.states.length ? input.states : [{ id: 'main' }];
  states.forEach((state, i) => {
    if (!state.id) throw new Error(`score.states[${i}].id is missing`);
    const anchor = {};
    for (const [name, value] of Object.entries(state.anchor || {})) {
      if (!CONTROLS.includes(name)) throw new Error(`score.states[${i}].anchor.${name} is not a mood control`);
      anchor[name] = clamp01(Number(value));
    }
    score.states.push({
      id: String(state.id),
      name: state.name || String(state.id),
      anchor,
      loopBars: Number(state.loopBars) || score.loopBars,
      enter: { on: score.transitions.switchOn, crossfadeBars: score.transitions.crossfadeBars, ...(state.enter || {}) },
    });
  });
  const stateIds = new Set(score.states.map((s) => s.id));

  (input.layers || []).forEach((layer, i) => {
    if (!layer.file && layer.track === undefined) throw new Error(`score.layers[${i}] needs a file or a MIDI track`);
    const state = layer.state === undefined ? score.states[0].id : String(layer.state);
    if (state !== '*' && !stateIds.has(state)) throw new Error(`score.layers[${i}].state "${state}" is not a state`);
    const role = ROLES.includes(layer.role) ? layer.role : 'pad';
    let range = layer.intensity;
    if (!Array.isArray(range)) range = [Number.isFinite(range) ? range : ROLE_ENTRY[role], 1];
    score.layers.push({
      id: layer.id || `layer${i}`,
      name: layer.name || layer.file || `track ${layer.track}`,
      file: layer.file || null,
      track: layer.track === undefined ? null : layer.track,
      voice: layer.voice || null,
      state,
      role,
      intensity: [clamp01(Number(range[0]) || 0), clamp01(range[1] === undefined ? 1 : Number(range[1]))],
      gain: Number.isFinite(layer.gain) ? layer.gain : 1,
    });
  });
  if (!score.layers.length) throw new Error('score has no layers');
  return score;
}

/** Intensity 0..1: the weighted average of the mood controls the score listens to. */
export function intensityOf(score, controls) {
  let total = 0;
  let weightSum = 0;
  for (const [name, weight] of Object.entries(score.intensity)) {
    total += (controls[name] || 0) * weight;
    weightSum += Math.abs(weight);
  }
  return weightSum ? clamp01(total / weightSum) : 0;
}

function distance(anchor, controls) {
  const names = Object.keys(anchor);
  if (!names.length) return 0.5;
  let sum = 0;
  for (const name of names) sum += (anchor[name] - (controls[name] || 0)) ** 2;
  return Math.sqrt(sum / names.length);
}

/**
 * The state the mood belongs to. `current` (a state id) is only left when another
 * anchor is closer by more than the score's hysteresis.
 */
export function pickState(score, controls, current = null) {
  let best = null;
  let bestDistance = Infinity;
  let currentDistance = Infinity;
  for (const state of score.states) {
    const d = distance(state.anchor, controls);
    if (state.id === current) currentDistance = d;
    if (d < bestDistance) {
      bestDistance = d;
      best = state.id;
    }
  }
  if (current && currentDistance - bestDistance <= score.hysteresis) return current;
  return best;
}

/** How loud a layer should be right now, 0..1, before its own gain. */
export function layerLevel(layer, intensity, controls) {
  const [enter, leave] = layer.intensity;
  // Fade in over a short band above the entry point so a layer does not snap on.
  let level = enter <= 0 ? 1 : smoothstep(enter - 0.04, enter + 0.06, intensity);
  if (leave < 1) level *= 1 - smoothstep(leave - 0.04, leave + 0.06, intensity);
  if (layer.role === 'melody') level *= smoothstep(0.02, 0.45, controls.melody);
  if (layer.role === 'drums' || layer.role === 'pulse') level *= smoothstep(0.05, 0.5, controls.pulse);
  return level;
}

/** Target level for every layer of one state: { layerId: level }. */
export function mixFor(score, stateId, controls) {
  const intensity = intensityOf(score, controls);
  const mix = {};
  for (const layer of score.layers) {
    if (layer.state !== stateId && layer.state !== '*') continue;
    mix[layer.id] = layerLevel(layer, intensity, controls) * layer.gain;
  }
  return mix;
}

// Starter modes: ready-made modes beyond the five core ones.
//
// They are not installed by default. `eddy presets add <name>` (or the "Add a starter
// mode" buttons in the player) saves one as a mode of yours, which you can then tune,
// rename by saving as new, or remove like any other custom mode.
//
// These are ordinary modes: everything here can also be done by hand or by an agent
// with save_mode. docs/CUSTOMIZING.md walks through how each was arrived at.

import { normalizeMode } from './modes.js';

export const PRESETS = [
  {
    name: 'Machine room',
    group: 'industrial',
    feel: 'Driving and mechanical; distorted bass, metal on the backbeat, no tune to follow',
    controls: { energy: 0.62, density: 0.6, brightness: 0.3, tension: 0.6, pulse: 0.85, space: 0.3, melody: 0.12, grit: 0.6, volume: 0.55 },
    palette: 'foundry',
    behavior: { drift: 0.02, typingPullback: 0.1, moments: 0.4, hooks: false, even: true },
  },
  {
    name: 'Night shift',
    group: 'industrial',
    feel: 'Slow, heavy and dim; a lopsided thud under a clipped pad. Debug, in a factory',
    controls: { energy: 0.3, density: 0.38, brightness: 0.22, tension: 0.45, pulse: 0.45, space: 0.55, melody: 0.05, grit: 0.45, volume: 0.5 },
    palette: 'foundry',
    behavior: { drift: 0.03, typingPullback: 0.25, moments: 0.5, hooks: false, even: true },
  },
  {
    name: 'Substation',
    group: 'industrial',
    feel: 'A low electrical hum in a large dark room; distant metal, no beat',
    controls: { energy: 0.2, density: 0.45, brightness: 0.2, tension: 0.55, pulse: 0, space: 0.75, melody: 0.1, grit: 0.35, volume: 0.5 },
    palette: 'substation',
    behavior: { drift: 0.03, driftMinutes: 12, typingPullback: 0.1, moments: 0.3, hooks: false, even: true },
  },
].map((preset) => ({ group: preset.group, ...normalizeMode({ ...preset, source: { type: 'synth' } }) }));

/** Find a preset by name or id, forgiving of case and spacing. */
export function findPreset(text) {
  const wanted = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return PRESETS.find((preset) => preset.id === wanted) || null;
}

/** What to hand to save_mode (or Modes.save) to install a preset. */
export function presetArguments(preset) {
  return {
    name: preset.name,
    feel: preset.feel,
    controls: preset.controls,
    palette: preset.palette,
    source: preset.source,
    behavior: preset.behavior,
  };
}

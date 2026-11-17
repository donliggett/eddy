// Long-form beds: split a piece of audio into scenes and choose between them.
//
// A bed plays a source far slower than real time (the player smears it with granular
// stretching), one scene at a time, with long crossfades. A scene is a region of the
// source plus two tags, energy and brightness, measured from the audio so the mood
// controls can choose a scene that fits.
//
// Pure: works on plain sample arrays. The player runs it once after decoding and sends
// the result to the server to keep.

import { clamp01 } from './controls.js';

export const BED_FORMAT = 'eddy-bed/1';

/** Equal-length scenes, used until the audio has been analyzed. */
export function evenScenes(duration, count) {
  const n = Math.max(1, count || Math.min(8, Math.round(duration / 20)));
  const scenes = [];
  for (let i = 0; i < n; i++) {
    scenes.push({ start: (duration * i) / n, end: (duration * (i + 1)) / n, energy: 0.5, brightness: 0.5 });
  }
  return scenes;
}

const mean = (list, from, to) => {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, from); i < Math.min(list.length, to); i++) {
    sum += list[i];
    n++;
  }
  return n ? sum / n : 0;
};

function normalise(list) {
  let low = Infinity;
  let high = -Infinity;
  for (const x of list) {
    if (x < low) low = x;
    if (x > high) high = x;
  }
  const range = high - low;
  return list.map((x) => (range > 1e-9 ? (x - low) / range : 0.5));
}

/**
 * Find scenes in mono audio.
 * @param {Float32Array|number[]} samples
 * @param {number} sampleRate
 * @param {{ count?: number }} options
 * @returns {{ start, end, energy, brightness }[]} in seconds, tags 0..1
 */
export function analyseScenes(samples, sampleRate, options = {}) {
  const duration = samples.length / sampleRate;
  if (!(duration > 0)) return [];
  const windowSeconds = duration < 16 ? 0.25 : 1;
  const size = Math.max(1, Math.floor(sampleRate * windowSeconds));
  const windows = Math.max(1, Math.floor(samples.length / size));
  const loudness = [];
  const crossings = [];
  for (let w = 0; w < windows; w++) {
    let sumSquares = 0;
    let zc = 0;
    let previous = samples[w * size];
    for (let i = w * size; i < (w + 1) * size; i++) {
      const x = samples[i];
      sumSquares += x * x;
      if ((x >= 0) !== (previous >= 0)) zc++;
      previous = x;
    }
    loudness.push(Math.log10(Math.sqrt(sumSquares / size) + 1e-5));
    crossings.push(zc / size);
  }
  const energy = normalise(loudness);
  const brightness = normalise(crossings);

  // About one scene per fifteen seconds of source, ten at most.
  let count = options.count || Math.round(duration / 15);
  count = Math.max(1, Math.min(10, count));
  if (duration < 8) count = 1;
  const minWindows = Math.max(2, Math.ceil(3 / windowSeconds));
  count = Math.min(count, Math.max(1, Math.floor(windows / minWindows)));

  // Novelty: how different the stretch after a point is from the stretch before it.
  const reach = Math.max(2, Math.round(3 / windowSeconds));
  const novelty = new Array(windows).fill(0);
  for (let i = reach; i < windows - reach; i++) {
    const de = mean(energy, i, i + reach) - mean(energy, i - reach, i);
    const db = mean(brightness, i, i + reach) - mean(brightness, i - reach, i);
    novelty[i] = Math.sqrt(de * de + db * db);
  }
  const spacing = Math.max(minWindows, Math.floor(windows / (count * 2)));
  const cuts = [];
  const ranked = novelty.map((value, index) => ({ value, index })).sort((a, b) => b.value - a.value);
  for (const { value, index } of ranked) {
    if (cuts.length >= count - 1 || value < 0.05) break;
    if (index < minWindows || windows - index < minWindows) continue;
    if (cuts.some((cut) => Math.abs(cut - index) < spacing)) continue;
    cuts.push(index);
  }
  // Not enough real changes: divide the longest remaining stretch until there are enough.
  while (cuts.length < count - 1) {
    const edges = [0, ...cuts.slice().sort((a, b) => a - b), windows];
    let widest = 0;
    for (let i = 1; i < edges.length - 1; i++) if (edges[i + 1] - edges[i] > edges[widest + 1] - edges[widest]) widest = i;
    const middle = Math.floor((edges[widest] + edges[widest + 1]) / 2);
    if (middle - edges[widest] < minWindows) break;
    cuts.push(middle);
  }
  const edges = [0, ...cuts.sort((a, b) => a - b), windows];
  const scenes = [];
  for (let i = 0; i < edges.length - 1; i++) {
    scenes.push({
      start: Math.round(edges[i] * windowSeconds * 100) / 100,
      end: i === edges.length - 2 ? Math.round(duration * 100) / 100 : Math.round(edges[i + 1] * windowSeconds * 100) / 100,
      energy: Math.round(mean(energy, edges[i], edges[i + 1]) * 100) / 100,
      brightness: Math.round(mean(brightness, edges[i], edges[i + 1]) * 100) / 100,
    });
  }
  return scenes;
}

/**
 * The scene that best fits the mood. Staying put is favored by `stickiness`, so a
 * scene changes only when another fits clearly better.
 */
export function pickScene(scenes, controls, current = -1, stickiness = 0.12) {
  if (!scenes.length) return -1;
  let best = 0;
  let bestScore = Infinity;
  scenes.forEach((scene, index) => {
    let score = Math.hypot(scene.energy - clamp01(controls.energy), (scene.brightness - clamp01(controls.brightness)) * 0.7);
    if (index === current) score -= stickiness;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}

// What each mode actually plays. Tests cannot hear, but they can count.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeBar, createComposer, PHRASE_BARS } from '../web/shared/composer.js';
import { PALETTES, paletteOf } from '../web/shared/palettes.js';
import { CORE_MODES } from '../src/modes.js';
import { SCALES, mod12 } from '../web/shared/music.js';

const PERC = new Set(['kick', 'hat', 'rim', 'tick']);

function play(modeId, bars = 64, overrides = {}, seed = 11) {
  const mode = CORE_MODES.find((m) => m.id === modeId);
  const palette = paletteOf(mode.palette);
  const state = createComposer(seed);
  const controls = { ...mode.controls, ...overrides };
  const out = [];
  for (let bar = 0; bar < bars; bar++) out.push(composeBar(state, { bar, controls, palette, behavior: mode.behavior }));
  return { bars: out, palette, mode };
}

const leadOf = (palette) => palette.voices.lead;

test('every core mode composes without errors and stays in its scale', () => {
  for (const mode of CORE_MODES) {
    const { bars, palette } = play(mode.id, 48);
    for (const { events, info } of bars) {
      const allowed = new Set(SCALES[info.scale].map((step) => mod12(palette.root + step)));
      for (const event of events) {
        assert.ok(event.step >= 0 && event.step < 16, `${mode.id}: step in the bar`);
        assert.ok(event.len > 0, `${mode.id}: positive length`);
        assert.ok(event.vel > 0 && event.vel <= 1.2, `${mode.id}: sane velocity`);
        if (PERC.has(event.voice)) continue;
        assert.ok(Number.isFinite(event.midi), `${mode.id}: pitched event has a note`);
        assert.ok(allowed.has(mod12(event.midi)), `${mode.id}: ${event.voice} note ${event.midi} is in ${info.scale}`);
      }
    }
  }
});

test('Drive is steady: a kick on every beat and a bass on every eighth, every bar', () => {
  const { bars } = play('drive', 32);
  for (const { events } of bars) {
    const kicks = events.filter((e) => e.voice === 'kick').map((e) => e.step);
    assert.deepEqual(kicks, [0, 4, 8, 12]);
    const bass = events.filter((e) => e.voice === 'bass').map((e) => e.step);
    assert.deepEqual(bass, [0, 2, 4, 6, 8, 10, 12, 14]);
  }
});

test('Debug has nothing hooky: no motif is ever written, even with melody turned up', () => {
  const mode = CORE_MODES.find((m) => m.id === 'debug');
  const state = createComposer(5);
  for (let bar = 0; bar < 64; bar++) {
    composeBar(state, { bar, controls: { ...mode.controls, melody: 0.9 }, palette: PALETTES.lowlight, behavior: mode.behavior });
    assert.equal(state.motif, null);
  }
});

test('Debug is low-key: sparse melody and no kit', () => {
  const { bars, palette } = play('debug', 64);
  const lead = bars.reduce((n, b) => n + b.events.filter((e) => e.voice === leadOf(palette)).length, 0);
  assert.ok(lead / 64 < 0.5, `fewer than one melody note every two bars (got ${lead} in 64)`);
  for (const { events } of bars) {
    assert.ok(!events.some((e) => e.voice === 'kick' || e.voice === 'hat' || e.voice === 'rim'));
  }
});

test('Write allows silence: some bars have no foreground at all', () => {
  const { bars, palette } = play('write', 96);
  const empty = bars.filter((b) => !b.events.some((e) => e.voice === leadOf(palette))).length;
  assert.ok(empty >= 20, `at least 20 of 96 bars leave the foreground empty (got ${empty})`);
  const withNotes = bars.length - empty;
  assert.ok(withNotes >= 10, `but it is not all silence (got ${withNotes} bars with notes)`);
});

test('Focus is close to static: one chord, no percussion, no melody', () => {
  const { bars } = play('focus', 64);
  const chords = new Set(bars.map((b) => b.info.chord));
  assert.equal(chords.size, 1);
  for (const { events } of bars) {
    assert.ok(events.every((e) => e.voice === 'drone'), 'only the drone sounds');
  }
  const struck = bars.filter((b) => b.events.length).length;
  assert.equal(struck, 64 / PALETTES.stillwater.barsPerChord, 'the drone is re-struck once per chord span');
});

test('Wind down is warm and unhurried: no percussion, slow tempo', () => {
  const { bars } = play('wind-down', 32);
  for (const { events, info } of bars) {
    assert.ok(!events.some((e) => PERC.has(e.voice)));
    assert.ok(info.tempo <= 66);
  }
});

test('more density means more notes', () => {
  const count = (density) => play('drive', 64, { density }).bars.reduce((n, b) => n + b.events.length, 0);
  const thin = count(0.1);
  const mid = count(0.5);
  const full = count(0.95);
  assert.ok(thin < mid && mid < full, `${thin} < ${mid} < ${full}`);
});

test('pulse brings the beat in and takes it away', () => {
  const kicks = (pulse) => play('drive', 16, { pulse }).bars.reduce((n, b) => n + b.events.filter((e) => e.voice === 'kick').length, 0);
  assert.equal(kicks(0.1), 0);
  assert.equal(kicks(0.4), 32);
  assert.equal(kicks(0.9), 64);
});

test('tension climbs the scale ladder one rung per phrase', () => {
  const state = createComposer(3);
  const palette = PALETTES.motorik;
  const scales = [];
  for (let bar = 0; bar < PHRASE_BARS * 4; bar++) {
    const tension = bar < PHRASE_BARS ? 0.05 : 0.95;
    const { info } = composeBar(state, { bar, controls: { ...CORE_MODES[0].controls, tension }, palette, behavior: {} });
    if (bar % PHRASE_BARS === 0) scales.push(info.scale);
  }
  assert.deepEqual(scales, ['mixolydian', 'dorian', 'aeolian', 'aeolian']);
});

test('same seed, same music', () => {
  const a = JSON.stringify(play('drive', 24, {}, 42).bars);
  const b = JSON.stringify(play('drive', 24, {}, 42).bars);
  const c = JSON.stringify(play('drive', 24, {}, 43).bars);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('with melody up, a motif returns within the phrase', () => {
  const mode = CORE_MODES.find((m) => m.id === 'drive');
  const state = createComposer(9);
  const rhythms = [];
  for (let bar = 0; bar < PHRASE_BARS; bar++) {
    const { events } = composeBar(state, { bar, controls: { ...mode.controls, melody: 0.9 }, palette: PALETTES.motorik, behavior: {} });
    // The arp shares the pluck voice in this palette; the motif's rhythm is on eighths.
    if (bar === 0) assert.ok(state.motif, 'a motif was written');
    rhythms.push(state.motif.slots.join(','));
  }
  assert.equal(new Set(rhythms).size, 1, 'one motif for the whole phrase');
});

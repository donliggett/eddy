// The grit control, the two industrial palettes, palette switching and starter modes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeskError, HeldError } from '../src/desk.js';
import { deltasFor, tagsFromNote } from '../src/feedback.js';
import { Modes, normalizeMode } from '../src/modes.js';
import { PRESETS, findPreset, presetArguments } from '../src/presets.js';
import { composeBar, createComposer, PHRASE_BARS } from '../web/shared/composer.js';
import { CONTROLS, DEFAULT_MOOD, fullMood } from '../web/shared/controls.js';
import { SCALES, mod12, pentatonicOf } from '../web/shared/music.js';
import { PALETTES, PALETTE_IDS } from '../web/shared/palettes.js';
import { makeDesk } from './helpers.js';

const PERC = new Set(['kick', 'hat', 'rim', 'tick', 'thud', 'clank', 'hiss']);
const preset = (id) => PRESETS.find((p) => p.id === id);

function play(paletteId, controls, bars = 64, behavior = {}, seed = 7) {
  const state = createComposer(seed);
  const out = [];
  for (let bar = 0; bar < bars; bar++) out.push(composeBar(state, { bar, controls, palette: PALETTES[paletteId], behavior }));
  return out;
}

// ---- grit ------------------------------------------------------------------------------

test('grit is a mood control like the others, and off by default', () => {
  assert.deepEqual(CONTROLS, ['energy', 'density', 'brightness', 'tension', 'pulse', 'space', 'melody', 'grit', 'volume']);
  assert.equal(DEFAULT_MOOD.grit, 0);
  const { desk, modes } = makeDesk();
  for (const mode of modes.all()) assert.equal(mode.controls.grit, 0, `${mode.id} ships clean`);
  desk.setMode('debug');
  assert.equal(desk.nudge({ grit: 0.3 }).mood.grit, 0.3);
  assert.equal(desk.setMood({ grit: 0.8 }).mood.grit, 0.8);
  assert.equal(desk.snapshot().effective.grit, 0.8);
});

test('moods and modes saved before grit existed still load, as clean', () => {
  const old = { energy: 0.4, density: 0.4, brightness: 0.4, tension: 0.1, pulse: 0.3, space: 0.5, melody: 0.2, volume: 0.6 };
  assert.equal(fullMood(old).grit, 0);
  assert.equal(fullMood({}, old).grit, 0, 'even when the old mood is the fallback');
  assert.equal(fullMood(old).volume, 0.6);
  const t = makeDesk();
  t.store.writeJson('modes/old-favorite.json', { format: 'eddy-mode/1', id: 'old-favorite', name: 'Old favorite', controls: old, palette: 'ember' });
  const mode = new Modes(t.store).get('old-favorite');
  assert.equal(mode.controls.grit, 0);
  assert.equal(mode.controls.energy, 0.4);
});

test('feedback can ask for more or less grit', () => {
  assert.deepEqual(tagsFromNote('needs more grit'), ['too_clean']);
  assert.deepEqual(tagsFromNote('make it heavier, more industrial'), ['too_clean']);
  assert.deepEqual(tagsFromNote('way too distorted now'), ['too_abrasive']);
  assert.deepEqual(tagsFromNote('more distortion please'), ['too_clean'], 'not both at once');
  assert.ok(deltasFor(['too_clean']).grit > 0);
  assert.ok(deltasFor(['too_abrasive']).grit < 0);
  const { desk, modes } = makeDesk();
  desk.setMode('debug');
  desk.feedback({ note: 'too polite, I want it dirtier' });
  assert.ok(desk.mood.grit > 0);
  assert.ok(modes.get('debug').learned.grit > 0, 'and the mode remembers');
});

// ---- the palettes ----------------------------------------------------------------------

test('the industrial palettes exist and say what they are', () => {
  for (const id of ['foundry', 'substation']) {
    assert.ok(PALETTE_IDS.includes(id));
    assert.match(PALETTES[id].about, /industrial/i);
    assert.deepEqual(PALETTES[id].ladder, ['aeolian', 'phrygian', 'locrian'], 'from dark to darkest');
  }
  assert.equal(pentatonicOf('locrian'), 'locrianPent');
  for (const step of SCALES.locrianPent) assert.ok(SCALES.locrian.includes(step), 'the melody notes sit inside the scale');
});

test('both palettes stay in their scale on every rung, at every level of activity', () => {
  for (const id of ['foundry', 'substation']) {
    for (const tension of [0.1, 0.5, 0.95]) {
      for (const drive of [0.1, 0.5, 0.95]) {
        const controls = fullMood({ energy: drive, density: drive, pulse: drive, tension, melody: 0.6, brightness: 0.3, grit: 0.5 });
        const bars = play(id, controls, 48);
        for (const { events, info } of bars) {
          const allowed = new Set(SCALES[info.scale].map((step) => mod12(PALETTES[id].root + step)));
          for (const event of events) {
            assert.ok(event.step >= 0 && event.step < 16 && event.len > 0 && event.vel > 0);
            if (PERC.has(event.voice)) continue;
            assert.ok(allowed.has(mod12(event.midi)), `${id}: ${event.voice} note ${event.midi} is in ${info.scale}`);
          }
        }
        const scales = new Set(bars.slice(PHRASE_BARS * 3).map((b) => b.info.scale));
        assert.deepEqual([...scales], [['aeolian', 'phrygian', 'locrian'][Math.min(2, Math.floor(tension * 3))]]);
      }
    }
  }
});

test('Machine room is a machine: the same hits in every bar of a phrase', () => {
  const mode = preset('machine-room');
  const bars = play('foundry', mode.controls, PHRASE_BARS * 4, mode.behavior);
  const hits = (bar) => JSON.stringify(bar.events.filter((e) => PERC.has(e.voice)).map((e) => [e.voice, e.step, e.vel]));
  for (let phrase = 0; phrase < 4; phrase++) {
    const first = hits(bars[phrase * PHRASE_BARS]);
    for (let i = 1; i < PHRASE_BARS; i++) assert.equal(hits(bars[phrase * PHRASE_BARS + i]), first, 'no variation inside a phrase');
  }
  for (const { events } of bars) {
    assert.deepEqual(events.filter((e) => e.voice === 'thud').map((e) => e.step), [0, 4, 8, 12, 14], 'four on the floor and a push');
    assert.deepEqual(events.filter((e) => e.voice === 'clank' && e.vel >= 0.5).map((e) => e.step), [4, 12], 'metal on the backbeat');
    assert.equal(events.filter((e) => e.voice === 'hiss').length, 16, 'steam on every sixteenth');
    assert.deepEqual(events.filter((e) => e.voice === 'grind').map((e) => e.step), [0, 2, 4, 6, 8, 10, 12, 14], 'bass on every eighth');
    assert.ok(!events.some((e) => e.voice === 'kick' || e.voice === 'hat'), 'none of the polite kit');
  }
  const state = createComposer(3);
  for (let bar = 0; bar < 32; bar++) {
    composeBar(state, { bar, controls: { ...mode.controls, melody: 0.9 }, palette: PALETTES.foundry, behavior: mode.behavior });
    assert.equal(state.motif, null, 'and no tune, however high melody goes');
  }
});

test('Night shift is slower and lopsided', () => {
  const mode = preset('night-shift');
  const bars = play('foundry', mode.controls, 16, mode.behavior);
  for (const { events, info } of bars) {
    assert.deepEqual(events.filter((e) => e.voice === 'thud').map((e) => e.step), [0, 10]);
    assert.ok(!events.some((e) => e.voice === 'hiss' && e.step % 4 !== 2), 'steam only on the offbeats');
    assert.ok(info.tempo < 105);
  }
});

test('Substation is a hum with no beat, and its fifth turns to a tritone at the darkest', () => {
  const mode = preset('substation');
  const bars = play('substation', mode.controls, 64, mode.behavior);
  for (const { events } of bars) assert.ok(!events.some((e) => PERC.has(e.voice)), 'no percussion at pulse 0');
  const voices = new Set(bars.flatMap((b) => b.events.map((e) => e.voice)));
  assert.ok(voices.has('hum'));
  assert.ok([...voices].every((v) => v === 'hum' || v === 'metal'), `only hum and distant metal (got ${[...voices]})`);
  const lead = bars.reduce((n, b) => n + b.events.filter((e) => e.voice === 'metal').length, 0);
  assert.ok(lead / 64 < 0.5, 'and the metal is rare');

  const root = PALETTES.substation.root;
  const stackAt = (tension) => play('substation', { ...mode.controls, tension }, 8, mode.behavior)[0].events.filter((e) => e.voice === 'hum').map((e) => e.midi - root);
  assert.ok(stackAt(0.2).includes(7) && !stackAt(0.2).includes(6), 'an open fifth while settled');
  assert.ok(stackAt(0.95).includes(6) && !stackAt(0.95).includes(7), 'a tritone at full tension');

  const pulsing = play('substation', { ...mode.controls, pulse: 0.4 }, 4, mode.behavior);
  assert.deepEqual(pulsing[0].events.filter((e) => e.voice === 'thud').map((e) => e.step), [0, 10], 'ask for pulse and a slow thud arrives');
});

test('the core palettes are untouched by the new percussion path', () => {
  for (const id of ['motorik', 'lowlight', 'paper', 'stillwater', 'ember']) {
    const voices = new Set(play(id, fullMood({ energy: 0.9, density: 0.9, pulse: 0.9, melody: 0.5 }), 16).flatMap((b) => b.events.map((e) => e.voice)));
    for (const voice of ['thud', 'clank', 'hiss', 'grind', 'furnace', 'hum', 'wire', 'metal']) assert.ok(!voices.has(voice), `${id} does not use ${voice}`);
  }
});

// ---- choosing a palette ----------------------------------------------------------------

test('any mode can be played through any palette, until the mode changes', () => {
  const { desk, states } = makeDesk();
  desk.setMode('debug');
  assert.equal(desk.snapshot().mode.palette, 'lowlight');
  const result = desk.setSource({ type: 'synth', palette: 'foundry' });
  assert.equal(result.palette, 'foundry');
  const snap = states.at(-1);
  assert.equal(snap.mode.palette, 'foundry');
  assert.equal(snap.mode.ownPalette, 'lowlight');
  assert.equal(snap.mode.id, 'debug', 'still Debug: same mood, different instruments');
  assert.equal(snap.transition.on, 'phrase', 'and it swaps on a phrase line');
  assert.equal(desk.describe().mode.palette, 'foundry');

  desk.setMode('write');
  assert.equal(desk.snapshot().mode.palette, 'paper', 'a mode change goes back to the mode\'s own palette');
  desk.setMode('debug');
  assert.equal(desk.snapshot().mode.palette, 'lowlight');
});

test('palette choices are checked, held and remembered', () => {
  const t = makeDesk();
  const { desk } = t;
  assert.throws(() => desk.setSource({ type: 'synth', palette: 'kazoo' }), (e) => e instanceof DeskError && /foundry, substation/.test(e.message));
  assert.throws(() => desk.setSource({ type: 'score', id: 'x', palette: 'foundry' }), DeskError);
  desk.setSource({ type: 'synth', palette: 'substation' });
  desk.setHold({ minutes: 10 });
  assert.throws(() => desk.setSource({ type: 'synth', palette: 'foundry' }), HeldError);
  assert.equal(desk.setSource({ type: 'synth', palette: 'foundry' }, { actor: 'user' }).palette, 'foundry');
  // Picking the mode's own palette is not an override at all.
  desk.setSource({ type: 'synth', palette: 'stillwater' }, { actor: 'user' });
  assert.equal(desk.paletteOverride, null);
  desk.setSource({ type: 'synth', palette: 'foundry' }, { actor: 'user' });
  const again = makeDesk();
  const restored = new (desk.constructor)({ store: t.store, modes: new Modes(t.store), library: t.library, now: () => t.clock.now });
  assert.equal(restored.snapshot().mode.palette, 'foundry', 'a restart keeps it');
  assert.equal(again.desk.snapshot().mode.palette, 'stillwater');
});

test('saving keeps the palette: as a new mode, or baked into the playing one', () => {
  const { desk, modes } = makeDesk();
  desk.setMode('debug');
  desk.setSource({ type: 'synth', palette: 'foundry' });
  desk.setMood({ grit: 0.5, brightness: 0.2 });
  const made = desk.saveMode({ name: 'Boiler debug', feel: 'Debug with the lights off' });
  assert.equal(modes.get('boiler-debug').palette, 'foundry');
  assert.equal(modes.get('boiler-debug').controls.grit, 0.5);
  assert.equal(made.created, true);
  assert.equal(modes.get('debug').palette, 'lowlight', 'Debug itself is unchanged');

  desk.saveMode();
  assert.equal(modes.get('debug').palette, 'foundry', 'saving to the playing mode bakes the palette in');
  assert.equal(desk.paletteOverride, null);
  assert.equal(desk.snapshot().mode.palette, 'foundry');
  desk.removeMode('debug');
  assert.equal(modes.get('debug').palette, 'lowlight', 'and reset puts it back');
});

// ---- starter modes ---------------------------------------------------------------------

test('starter modes are valid modes that nobody has to install', () => {
  assert.deepEqual(PRESETS.map((p) => p.id), ['machine-room', 'night-shift', 'substation']);
  const { desk, modes } = makeDesk();
  assert.equal(modes.all().length, 5, 'not installed by default');
  for (const p of PRESETS) {
    assert.equal(p.group, 'industrial');
    assert.ok(PALETTE_IDS.includes(p.palette));
    assert.ok(p.controls.grit >= 0.3, `${p.id} is gritty`);
    assert.ok(p.controls.brightness <= 0.3, `${p.id} is dark`);
    assert.equal(p.behavior.hooks, false);
    assert.doesNotThrow(() => normalizeMode(presetArguments(p)));
  }
  assert.equal(findPreset('Machine Room').id, 'machine-room');
  assert.equal(findPreset('nope'), null);

  const saved = desk.saveMode(presetArguments(findPreset('night shift')));
  assert.equal(saved.created, true);
  assert.equal(desk.setMode('night-shift').mode, 'night-shift');
  const snap = desk.snapshot();
  assert.equal(snap.mode.palette, 'foundry');
  assert.equal(snap.mood.grit, 0.45);
  assert.equal(snap.mode.core, false, 'it is the user\'s mode now: tunable and removable');
  assert.deepEqual(desk.removeMode('night-shift'), { removed: 'night-shift' });
});

// ---- the grit stage's gains ------------------------------------------------------------

test('grit at zero leaves the mix exactly alone, and rises smoothly from there', async () => {
  const { gritGains } = await import('../web/engine/engine.js');
  const [clean, , dirty] = gritGains(0);
  assert.equal(clean, 1);
  assert.equal(dirty, 0);
  let previous = gritGains(0);
  for (let g = 0.01; g <= 1.0001; g += 0.01) {
    const now = gritGains(g);
    assert.ok(now[0] <= previous[0], 'the clean signal only goes down');
    assert.ok(now[1] > previous[1], 'the drive only goes up');
    assert.ok(Math.abs(now[0] - previous[0]) < 0.08 && Math.abs(now[2] - previous[2]) < 0.08, 'no jumps');
    previous = now;
  }
  assert.ok(gritGains(1)[0] < 1e-9, 'at full grit nothing clean is left');
  assert.deepEqual(gritGains(undefined), gritGains(0), 'a mood from before grit existed is clean');
  assert.deepEqual(gritGains(7), gritGains(1));
});

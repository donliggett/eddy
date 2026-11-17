import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeskError, HeldError } from '../src/desk.js';
import { moodOf } from '../src/modes.js';
import { makeDesk } from './helpers.js';

test('switching mode moves the mood to the mode and lands on a phrase line', () => {
  const { desk, modes, states } = makeDesk();
  const result = desk.setMode('Debug');
  assert.equal(result.mode, 'debug');
  assert.deepEqual(desk.mood, moodOf(modes.get('debug')));
  const last = states.at(-1);
  assert.equal(last.mode.id, 'debug');
  assert.deepEqual(last.transition.on, 'phrase');
  assert.equal(last.transition.by, 'agent');
  assert.ok(last.rev > 0);
});

test('mode names are forgiving, unknown ones are explained', () => {
  const { desk } = makeDesk();
  assert.equal(desk.setMode('wind down').mode, 'wind-down');
  assert.equal(desk.setMode('WIND_DOWN').mode, 'wind-down');
  assert.throws(() => desk.setMode('party'), (error) => error instanceof DeskError && /drive, debug, write, focus, wind-down/.test(error.message));
});

test('nudge is relative, set is absolute, both clamp and land on a bar line', () => {
  const { desk, states } = makeDesk();
  desk.setMode('debug');
  const before = desk.mood.brightness;
  const result = desk.nudge({ brightness: 0.1 });
  assert.ok(Math.abs(desk.mood.brightness - (before + 0.1)) < 1e-9);
  assert.deepEqual(Object.keys(result.changed), ['brightness']);
  assert.equal(states.at(-1).transition.on, 'bar');
  assert.equal(states.at(-1).transition.bars, 2);
  desk.nudge({ brightness: 1 });
  assert.equal(desk.mood.brightness, 1, 'clamped at the top');
  desk.setMood({ energy: 0.42, space: 0.9 }, { bars: 8 });
  assert.equal(desk.mood.energy, 0.42);
  assert.equal(desk.mood.space, 0.9);
  assert.equal(states.at(-1).transition.bars, 8);
  assert.throws(() => desk.setMood({ loudness: 0.5 }), /not a mood control/);
  assert.throws(() => desk.setMood({ energy: 3 }), /from 0 to 1/);
  assert.throws(() => desk.nudge({}), /at least one/);
});

test('a hold stops agents and passive mode, never the user', () => {
  const { desk, advance } = makeDesk();
  desk.setMode('write');
  desk.setHold({ minutes: 30, reason: 'on a roll' });
  assert.throws(() => desk.setMode('drive'), (error) => error instanceof HeldError && /30 minutes/.test(error.message) && /do not retry/.test(error.message));
  assert.throws(() => desk.nudge({ energy: 0.2 }), HeldError);
  assert.throws(() => desk.setMood({ energy: 0.2 }), HeldError);
  assert.throws(() => desk.setSource({ type: 'synth' }), HeldError);
  assert.throws(() => desk.setPassive(true), HeldError);
  assert.throws(() => desk.setMode('drive', { actor: 'passive' }), HeldError);
  assert.equal(desk.modeId, 'write', 'nothing changed');

  assert.equal(desk.setMode('focus', { actor: 'user' }).mode, 'focus', 'the user is never refused');

  // Less sound is always allowed.
  assert.equal(desk.duck({ seconds: 5 }).ducked, true);
  assert.equal(desk.stop().playing, false);
  assert.throws(() => desk.play(), HeldError, 'but an agent may not start it again');

  advance(31 * 60);
  assert.equal(desk.activeHold(), null, 'the hold expires by itself');
  assert.equal(desk.play().playing, true);
});

test('a hold the user set in the player cannot be released by an agent', () => {
  const { desk } = makeDesk();
  desk.setHold({ minutes: 60, actor: 'user' });
  assert.throws(() => desk.releaseHold(), /only they can release it/);
  assert.throws(() => desk.setHold({ minutes: 1 }), /only they can change it/);
  assert.equal(desk.releaseHold({ actor: 'user' }).held, false);
  desk.setHold({ minutes: 60 });
  assert.equal(desk.releaseHold().held, false, 'a hold an agent set at the user\'s request can be released the same way');
});

test('moments become gestures, scaled by the mode, and are not spammed', () => {
  const t = makeDesk();
  const { desk, moments, advance } = t;
  desk.setMode('debug');
  assert.equal(desk.moment({ type: 'tests_passed' }).played, false, 'no player open: nothing to play on');
  t.openPlayer();
  advance(2);
  const first = desk.moment({ type: 'tests_passed' });
  assert.equal(first.played, true);
  assert.equal(first.gesture, 'resolve');
  assert.equal(moments.length, 1);
  assert.ok(Math.abs(moments[0].intensity - 0.6 * 0.7) < 0.011, 'default intensity times how much Debug cares');
  assert.equal(desk.moment({ type: 'build_succeeded' }).played, false, 'same gesture straight away is dropped');
  advance(3);
  assert.equal(desk.moment({ type: 'Tests Failed' }).gesture, 'dip', 'names are forgiving');
  assert.equal(desk.context.current().tests, 'failing', 'and the event is remembered as a signal');
  assert.throws(() => desk.moment({ type: 'confetti' }), /not a moment Eddy knows/);

  advance(3);
  desk.setHold({ minutes: 10, moments: false });
  assert.equal(desk.moment({ type: 'task_done' }).played, false);
  desk.releaseHold();
  desk.stop();
  assert.equal(desk.moment({ type: 'task_done' }).why, 'nothing is playing');
});

test('feedback adjusts now and teaches the mode', () => {
  const { desk, modes, store } = makeDesk();
  desk.setMode('debug');
  const base = moodOf(modes.get('debug'));
  const result = desk.feedback({ note: 'this is too busy and a bit harsh' });
  assert.deepEqual(result.understood.sort(), ['too_bright', 'too_busy']);
  assert.ok(desk.mood.density < base.density);
  assert.ok(desk.mood.brightness < base.brightness);
  const learned = modes.get('debug').learned;
  assert.ok(learned.density < 0 && learned.brightness < 0, 'the mode leans that way next time');
  assert.ok(Math.abs(learned.density - -0.06) < 1e-9, 'by half of the change');

  desk.setMode('focus');
  desk.setMode('debug');
  assert.ok(desk.mood.density < base.density, 'coming back to the mode starts from what it learned');

  const log = store.readLines('feedback.jsonl');
  assert.equal(log.length, 1);
  assert.equal(log[0].mode, 'debug');
  assert.equal(log[0].note, 'this is too busy and a bit harsh');

  assert.throws(() => desk.feedback({ tags: ['too_purple'] }), /not a feedback tag/);
  assert.match(desk.feedback({ note: 'hmm' }).note, /no adjustment was recognized/);
});

test('"just right" leans the mode toward what is playing', () => {
  const { desk, modes } = makeDesk();
  desk.setMode('write');
  desk.nudge({ space: -0.3 });
  desk.feedback({ note: 'perfect, keep this' });
  assert.ok(modes.get('write').learned.space < -0.05);
});

test('saving tunes the playing mode or makes a new one; core modes can be reset', () => {
  const { desk, modes, store } = makeDesk();
  desk.setMode('focus');
  desk.nudge({ brightness: 0.2 });
  const tuned = desk.saveMode();
  assert.equal(tuned.saved, 'focus');
  assert.equal(tuned.created, false);
  assert.equal(modes.get('focus').controls.brightness, 0.5);
  assert.equal(modes.get('focus').tuned, true);
  assert.ok(store.exists('modes', 'focus.json'));

  const custom = desk.saveMode({ name: 'Rainy Sunday', feel: 'slow and gray', palette: 'ember' });
  assert.equal(custom.saved, 'rainy-sunday');
  assert.equal(custom.created, true);
  assert.equal(modes.get('rainy-sunday').palette, 'ember');
  assert.equal(desk.setMode('rainy sunday').mode, 'rainy-sunday');

  assert.throws(() => desk.saveMode({ name: 'Bad', palette: 'kazoo' }), DeskError);
  assert.throws(() => desk.saveMode({ name: 'Bad', source: { type: 'bed', id: 'nope' } }), /no bed/);

  assert.deepEqual(desk.removeMode('rainy-sunday'), { removed: 'rainy-sunday' });
  assert.equal(desk.modeId, 'focus', 'removing the playing mode falls back to Focus');
  assert.deepEqual(desk.removeMode('focus'), { reset: 'focus' });
  assert.equal(modes.get('focus').controls.brightness, 0.3, 'back to how it shipped');
  assert.ok(store.exists('trash'), 'removed files go to trash, not away');
});

test('state survives a restart', async () => {
  const first = makeDesk();
  first.desk.setMode('write');
  first.desk.nudge({ volume: -0.2 });
  first.desk.setHold({ minutes: 60 });
  const { Desk } = await import('../src/desk.js');
  const { Modes } = await import('../src/modes.js');
  const again = new Desk({ store: first.store, modes: new Modes(first.store), library: first.library, now: () => first.clock.now });
  assert.equal(again.modeId, 'write');
  assert.equal(again.mood.volume, first.desk.mood.volume);
  assert.ok(again.activeHold());
});

test('Wind down fades to silence and then stops', () => {
  const { desk, advance } = makeDesk();
  desk.setMode('wind-down');
  desk.evaluate();
  assert.deepEqual(desk.snapshot().offsets, {});
  advance(22.5 * 60);
  desk.evaluate();
  const half = desk.snapshot();
  assert.ok(Math.abs(half.effective.volume - desk.mood.volume / 2) < 0.02, 'half way down at half time');
  assert.ok(half.effective.energy < desk.mood.energy);
  advance(23 * 60);
  desk.evaluate();
  assert.equal(desk.playing, false);
  assert.match(desk.snapshot().stopReason, /finished fading/);
  desk.play({ actor: 'user' });
  desk.evaluate();
  assert.ok(desk.snapshot().effective.volume > 0.4, 'starting again starts the fade over');
});

test('describe() is the compact reading an agent gets', () => {
  const t = makeDesk();
  t.desk.setMode('drive');
  let view = t.desk.describe();
  assert.equal(view.mode.id, 'drive');
  assert.equal(view.player.connected, false);
  assert.match(view.player.hint, /No player is open/);
  assert.equal(view.mood.sounding, null);
  t.openPlayer();
  view = t.desk.describe();
  assert.equal(view.player.connected, true);
  assert.ok(view.mood.sounding);
  assert.match(view.last_change.lands, /phrase line/);
});

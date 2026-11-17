import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSignals, typingLevel } from '../src/context.js';
import { Autopilot, PASSIVE_DEFAULTS, infer, reactiveOffsets } from '../src/passive.js';
import { categorise, readSample } from '../src/sensors/desktop.js';
import { calendarSignals, parseEvents } from '../src/calendar.js';
import { makeDesk } from './helpers.js';

test('signals, not content: anything that could carry content is refused', () => {
  const { accepted, refused } = validateSignals({
    activity: 'writing',
    typing_cpm: 240,
    car_connected: false,
    window_title: 'Q3 layoffs plan.docx',
    text: 'Dear Sam, I regret to',
    app: 'Microsoft Word - resignation letter',
    activity_note: 'coding',
  });
  assert.deepEqual(accepted, { activity: 'writing', typing_cpm: 240, car_connected: false });
  assert.equal(refused.length, 4);
  assert.match(refused[0], /signals, not content/);
  assert.match(refused.join(' '), /app must be one of/);
});

test('signal values are checked for type and range', () => {
  assert.equal(validateSignals({ idle_seconds: -5 }).refused.length, 1);
  assert.equal(validateSignals({ idle_seconds: '12' }).refused.length, 1);
  assert.equal(validateSignals({ car_connected: 'yes' }).refused.length, 1);
  assert.equal(validateSignals({ typing: 'furious' }).refused.length, 1);
  assert.deepEqual(validateSignals({ activity: null }).accepted, { activity: null }, 'null clears');
  assert.equal(validateSignals('activity=coding').refused.length, 1);
});

test('the desk refuses content too, and stores nothing of it', () => {
  const { desk } = makeDesk();
  const result = desk.reportContext({ app: 'editor', document: 'secrets.txt' });
  assert.deepEqual(result.accepted, { app: 'editor' });
  assert.equal(result.refused.length, 1);
  assert.deepEqual(Object.keys(desk.context.describe()), ['app']);
  assert.ok(!JSON.stringify(desk.snapshot()).includes('secrets'));
});

test('signals expire when nobody refreshes them', () => {
  const { desk, advance } = makeDesk();
  desk.reportContext({ app: 'editor', typing: 'steady' });
  assert.equal(desk.context.current().typing, 'steady');
  advance(25);
  assert.equal(desk.context.current().typing, undefined, 'typing lasts 20 seconds');
  assert.equal(desk.context.current().app, 'editor');
  advance(6 * 60);
  assert.equal(desk.context.current().app, undefined, 'app focus lasts 5 minutes');
});

test('idle time keeps counting between reports', () => {
  const { desk, advance } = makeDesk();
  desk.reportContext({ idle_seconds: 40 });
  advance(30);
  assert.equal(desk.context.current().idle_seconds, 70);
});

test('infer: what each context suggests', () => {
  const day = { hour: 14 };
  assert.equal(infer({ ...day, car_connected: true }).mode, 'drive');
  assert.equal(infer({ ...day, car_connected: true }).urgent, true);
  assert.equal(infer({ ...day, app: 'editor' }).mode, 'debug');
  assert.equal(infer({ ...day, app: 'terminal' }).mode, 'debug');
  assert.equal(infer({ ...day, app: 'docs' }).mode, 'write');
  assert.equal(infer({ ...day, app: 'browser' }).mode, null, 'a browser says nothing: keep what is playing');
  assert.equal(infer({ ...day }).mode, 'focus');
  assert.equal(infer({ hour: 22.5 }).mode, 'wind-down');
  assert.equal(infer({ hour: 22.5, app: 'editor' }).mode, 'debug', 'working late is still working');
  assert.equal(infer({ ...day, activity: 'writing', app: 'editor' }).mode, 'write', 'what the user said beats what the sensor sees');
  assert.equal(infer({ ...day, calendar: 'focus_block' }).mode, 'focus');
  assert.equal(infer({ ...day, tests: 'failing' }).mode, 'debug');
});

test('infer: when to step back', () => {
  const day = { hour: 14 };
  assert.equal(infer({ ...day, app: 'call' }).level, 'hush');
  assert.equal(infer({ ...day, calendar: 'busy' }).level, 'hush');
  assert.equal(infer({ ...day, app: 'media' }).level, 'hush');
  assert.equal(infer({ ...day, idle_seconds: 1000 }).level, 'away');
  assert.equal(infer({ ...day, idle_seconds: 3000 }).level, 'asleep');
  assert.equal(infer({ ...day, app: 'editor', idle_seconds: 30 }).level, 'normal');
});

test('reactive offsets: recede while typing, fill back in on a pause', () => {
  const write = { typingPullback: 0.6 };
  const typing = reactiveOffsets({ typing: 'steady', sinceTyping: Infinity }, write);
  assert.ok(typing.density < 0 && typing.melody < 0);
  const paused = reactiveOffsets({ sinceTyping: 5 }, write);
  assert.ok(paused.melody > 0 && paused.density > 0, 'a touch more than before, just after stopping');
  assert.deepEqual(reactiveOffsets({ sinceTyping: 120 }, write), {}, 'and back to plain after half a minute');
  assert.deepEqual(reactiveOffsets({ typing: 'burst', sinceTyping: Infinity }, { typingPullback: 0 }), {}, 'a mode can opt out');
  const idle = reactiveOffsets({ idle_seconds: 300, sinceTyping: Infinity }, write);
  assert.ok(idle.density < 0, 'thin out when nobody is there');
});

test('the desk applies typing pullback as an offset, not as a change to the mood', () => {
  const { desk, states, advance } = makeDesk();
  desk.setMode('write', { actor: 'user' });
  const mood = { ...desk.mood };
  desk.reportContext({ typing_cpm: 260 }, { source: 'sensor' });
  const snap = states.at(-1);
  assert.deepEqual(desk.mood, mood, 'the mood the user set is untouched');
  assert.ok(snap.effective.melody < mood.melody);
  assert.ok(snap.effective.density < mood.density);
  assert.equal(snap.transition.kind, 'reactive');
  assert.equal(snap.transition.bars, 1, 'quick: one bar');
  advance(25);
  desk.evaluate();
  assert.ok(states.at(-1).effective.melody > mood.melody, 'filled back in after the pause');
});

test('autopilot is patient, except when it should not be', () => {
  const pilot = new Autopilot(PASSIVE_DEFAULTS);
  const editor = infer({ hour: 14, app: 'editor' });
  let now = 1_000_000;
  assert.equal(pilot.step(editor, 'focus', now), null, 'not yet');
  now += 30_000;
  assert.equal(pilot.step(editor, 'focus', now), null, 'still within the wait');
  now += 20_000;
  assert.equal(pilot.step(editor, 'focus', now), 'debug', 'after 45 seconds of the same suggestion');

  // A glance at another window resets the wait.
  const docs = infer({ hour: 14, app: 'docs' });
  now += 200_000;
  assert.equal(pilot.step(docs, 'debug', now), null);
  now += 10_000;
  assert.equal(pilot.step(editor, 'debug', now), null);
  now += 40_000;
  assert.equal(pilot.step(docs, 'debug', now), null, 'the wait started over');

  const car = infer({ hour: 14, car_connected: true });
  assert.equal(pilot.step(car, 'debug', now), 'drive', 'the car does not wait');
});

test('autopilot respects a hand-picked mode until the context changes', () => {
  const pilot = new Autopilot(PASSIVE_DEFAULTS);
  const editor = infer({ hour: 14, app: 'editor' });
  const docs = infer({ hour: 14, app: 'docs' });
  let now = 5_000_000;
  pilot.override('debug');
  now += 600_000;
  assert.equal(pilot.step(editor, 'write', now), null, 'the user chose Write while the editor suggested Debug: leave it');
  now += 600_000;
  assert.equal(pilot.step(editor, 'write', now), null);
  assert.equal(pilot.step(docs, 'focus', now), null, 'context changed: the wait starts');
  now += 50_000;
  assert.equal(pilot.step(docs, 'focus', now), 'write');
});

test('passive mode runs unattended: it follows context with no agent involved', () => {
  const t = makeDesk({ at: Date.parse('2026-11-16T10:00:00') });
  const { desk, advance } = t;
  t.openPlayer();
  desk.setPassive(true, { actor: 'user' });
  assert.equal(desk.modeId, 'focus', 'nothing in particular: Focus');

  desk.reportContext({ app: 'editor', idle_seconds: 2 }, { source: 'sensor' });
  assert.equal(desk.modeId, 'focus', 'not at once');
  for (let i = 0; i < 30; i++) {
    advance(2);
    desk.reportContext({ app: 'editor', idle_seconds: 1 }, { source: 'sensor' });
  }
  assert.equal(desk.modeId, 'debug', 'the editor has been in focus long enough');
  assert.equal(desk.snapshot().transition.by, 'passive');
  assert.equal(desk.snapshot().passive.reason, 'code editor in focus');

  // A call: step aside completely, then come back.
  desk.reportContext({ app: 'call' }, { source: 'sensor' });
  assert.equal(desk.snapshot().effective.volume, 0);
  assert.equal(desk.modeId, 'debug', 'the mode is kept for afterwards');
  desk.reportContext({ app: 'editor' }, { source: 'sensor' });
  assert.ok(desk.snapshot().effective.volume > 0.3);

  // Walk away: quieter, then silent. Come back: it returns.
  desk.reportContext({ idle_seconds: 1000 }, { source: 'sensor' });
  assert.equal(desk.snapshot().passive.level, 'away');
  desk.reportContext({ idle_seconds: 3000 }, { source: 'sensor' });
  assert.equal(desk.snapshot().effective.volume, 0);
  desk.reportContext({ idle_seconds: 0 }, { source: 'sensor' });
  assert.equal(desk.snapshot().passive.level, 'normal');

  // The car is immediate.
  desk.reportContext({ car_connected: true });
  assert.equal(desk.modeId, 'drive');
});

test('passive mode at night winds down, and a hold freezes it', () => {
  const t = makeDesk({ at: Date.parse('2026-11-16T22:15:00') });
  const { desk, advance } = t;
  desk.setPassive(true, { actor: 'user' });
  assert.equal(desk.modeId, 'wind-down');
  assert.equal(desk.snapshot().passive.reason, 'late in the day');

  desk.setHold({ minutes: 20, actor: 'user' });
  for (let i = 0; i < 40; i++) {
    advance(2);
    desk.reportContext({ app: 'editor' }, { source: 'sensor' });
  }
  assert.equal(desk.modeId, 'wind-down', 'held: passive mode does not switch');
});

test('typing levels', () => {
  assert.equal(typingLevel(0), 'none');
  assert.equal(typingLevel(60), 'light');
  assert.equal(typingLevel(200), 'steady');
  assert.equal(typingLevel(450), 'burst');
});

test('desktop sensor: process names become categories and go no further', () => {
  assert.equal(categorise('Code'), 'editor');
  assert.equal(categorise('WindowsTerminal.exe'), 'terminal');
  assert.equal(categorise('WINWORD'), 'docs');
  assert.equal(categorise('SomeBankingApp'), 'other');
  assert.equal(categorise(''), null);
  const signals = readSample('{"app":"SomeBankingApp","idle":12.4,"keys":7,"span":2}');
  assert.deepEqual(signals, { app: 'other', idle_seconds: 12, typing_cpm: 210 });
  assert.ok(!JSON.stringify(signals).includes('Banking'));
  assert.equal(readSample('not json'), null);
});

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:1
SUMMARY:Board meeting about the acquisition
DESCRIPTION:Very secret
LOCATION:Room 4
DTSTART:20261116T150000Z
DTEND:20261116T160000Z
END:VEVENT
BEGIN:VEVENT
UID:2
SUMMARY:Standup
DTSTART;TZID=America/New_York:20261102T093000
DURATION:PT15M
RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR
EXDATE;TZID=America/New_York:20261118T093000
END:VEVENT
BEGIN:VEVENT
UID:3
SUMMARY:Holiday
DTSTART;VALUE=DATE:20261116
DTEND;VALUE=DATE:20261117
END:VEVENT
BEGIN:VEVENT
UID:4
SUMMARY:Tentative thing I declined
DTSTART:20261116T150000Z
DTEND:20261116T160000Z
TRANSP:TRANSPARENT
END:VEVENT
END:VCALENDAR`;

test('calendar: only times are read, never what the event is', () => {
  const events = parseEvents(ICS);
  assert.equal(events.length, 2, 'all-day and transparent events do not count');
  const text = JSON.stringify(events);
  for (const secret of ['Board', 'acquisition', 'secret', 'Room', 'Standup']) assert.ok(!text.includes(secret));
});

test('calendar: busy now, and minutes to the next event', () => {
  const events = parseEvents(ICS);
  assert.deepEqual(calendarSignals(events, Date.parse('2026-11-16T15:30:00Z')), { calendar: 'busy', next_event_minutes: Math.round((Date.parse('2026-11-20T14:30:00Z') - Date.parse('2026-11-16T15:30:00Z')) / 60000) });
  // Monday 16 Nov 2026, 09:30 New York is 14:30 UTC (standard time).
  assert.equal(calendarSignals(events, Date.parse('2026-11-16T14:35:00Z')).calendar, 'busy', 'the weekly standup recurs');
  assert.equal(calendarSignals(events, Date.parse('2026-11-16T14:50:00Z')).calendar, 'free');
  assert.equal(calendarSignals(events, Date.parse('2026-11-16T14:50:00Z')).next_event_minutes, 10);
  assert.equal(calendarSignals(events, Date.parse('2026-11-18T14:35:00Z')).calendar, 'free', 'the excluded Wednesday is skipped');
  assert.equal(calendarSignals(events, Date.parse('2026-11-17T14:35:00Z')).calendar, 'free', 'not on Tuesdays');
});

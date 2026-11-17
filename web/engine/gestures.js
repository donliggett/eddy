// Moments: small musical gestures that answer an event.
//
// A gesture is played in the key of whatever is sounding, on the next eighth note, so
// it belongs to the music instead of interrupting it. When the key is not known (a
// score or bed ingested without one), pitched gestures fall back to a breath of noise.
//
//   resolve   fifth to home, with a third above: a quiet "that's settled"
//   lift      a rising figure over a soft swell
//   dip       two low notes stepping down and not arriving. Never a buzzer.
//   ping      one note
//   shimmer   two high, faint notes
//   breath    the whole mix dips for two bars and returns

import { degreeToMidi } from '../shared/music.js';

export function playGesture(engine, moment) {
  const { ctx, voices } = engine;
  const level = Math.max(0, Math.min(1, moment.intensity));
  if (level <= 0) return;
  const bar = engine.currentBar();
  const eighth = bar.dur / 8;
  const now = ctx.currentTime + 0.06;
  const time = bar.time + Math.ceil((now - bar.time) / eighth) * eighth;
  const beat = bar.dur / 4;
  const dest = engine.gestureBus;
  const tone = engine.sounding ? engine.sounding.brightness : 0.5;

  if (moment.gesture === 'breath') {
    const param = engine.breath.gain;
    param.cancelScheduledValues(time);
    param.setValueAtTime(1, time);
    param.linearRampToValueAtTime(1 - 0.5 * level, time + bar.dur);
    param.linearRampToValueAtTime(1, time + bar.dur * 3);
    return;
  }

  const harmony = engine.active ? engine.active.harmony() : null;
  if (!harmony) {
    const rising = moment.gesture !== 'dip';
    voices.play('breath', dest, { time, dur: moment.gesture === 'ping' ? beat : beat * 2, vel: level, rising });
    return;
  }

  // Scale degrees above the home note an octave over the pads.
  const high = (degree) => degreeToMidi(harmony.root + 24, harmony.scale, degree);
  const mid = (degree) => degreeToMidi(harmony.root + 12, harmony.scale, degree);
  const note = (voice, midi, at, dur, vel) => voices.play(voice, dest, { midi, time: time + at, dur, vel: vel * level, tone });

  switch (moment.gesture) {
    case 'resolve':
      note('glass', high(4), 0, beat, 0.6);
      note('glass', high(7), beat, beat * 3, 0.75);
      note('glass', high(9), beat * 1.5, beat * 3, 0.35);
      break;
    case 'lift':
      [0, 2, 4, 7, 9].forEach((degree, i) => note('glass', high(degree), i * eighth, beat * 2, 0.45 + i * 0.07));
      for (const degree of [0, 4, 8]) note('soft', mid(degree), 0, bar.dur * 1.5, 0.7);
      break;
    case 'dip':
      note('soft', mid(2), 0, beat * 1.5, 0.8);
      note('soft', mid(1), beat * 1.5, beat * 2.5, 0.7);
      break;
    case 'shimmer':
      note('glass', high(7), 0, beat, 0.3);
      note('glass', high(11), eighth, beat, 0.25);
      break;
    default:
      note('glass', high(4), 0, beat * 2, 0.55);
  }
}

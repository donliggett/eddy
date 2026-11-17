import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Glide, boundary } from '../web/shared/glide.js';
import { CONTROLS, fullMood } from '../web/shared/controls.js';

const mood = (overrides) => fullMood({ energy: 0.2, density: 0.2, brightness: 0.2, tension: 0.2, pulse: 0.2, space: 0.2, melody: 0.2, volume: 0.5, ...overrides });

test('a change waits for the bar line, then arrives on a bar line', () => {
  const glide = new Glide(mood());
  const requestedAt = 5.37;
  const start = boundary(requestedAt, 'bar');
  assert.equal(start, 6);
  glide.retarget(mood({ energy: 0.8 }), start, 2);

  assert.equal(glide.valueOf('energy', 5.37), 0.2, 'nothing moves before the line');
  assert.equal(glide.valueOf('energy', 5.999), 0.2);
  assert.equal(glide.valueOf('energy', 6), 0.2, 'the move starts exactly on the line');
  assert.ok(glide.valueOf('energy', 6.5) > 0.2);
  assert.ok(Math.abs(glide.valueOf('energy', 7) - 0.5) < 1e-9, 'halfway at the middle bar line');
  assert.equal(glide.valueOf('energy', 8), 0.8, 'arrived on the line');
  assert.equal(glide.valueOf('energy', 20), 0.8);
  assert.deepEqual(glide.last, { start: 6, end: 8 });
});

test('the move is monotonic and has no jumps', () => {
  const glide = new Glide(mood());
  glide.retarget(mood({ brightness: 0.9 }), 2, 4);
  let previous = glide.valueOf('brightness', 0);
  for (let position = 0; position <= 8; position += 0.01) {
    const value = glide.valueOf('brightness', position);
    assert.ok(value >= previous - 1e-12, 'never goes backwards');
    assert.ok(value - previous < 0.01, 'no step larger than a hundredth per hundredth of a bar');
    previous = value;
  }
  assert.equal(previous, 0.9);
});

test('a change that interrupts a move carries on from where the fader is', () => {
  const glide = new Glide(mood());
  glide.retarget(mood({ density: 1 }), 0, 4);
  const midway = glide.valueOf('density', 2);
  assert.ok(midway > 0.2 && midway < 1);
  glide.retarget(mood({ density: 0 }), 3, 2);
  const atInterrupt = glide.valueOf('density', 2.999);
  const justAfter = glide.valueOf('density', 3.001);
  assert.ok(Math.abs(atInterrupt - justAfter) < 0.01, 'continuous across the interruption');
  assert.equal(glide.valueOf('density', 5), 0);
});

test('a newer change replaces one that has not started', () => {
  const glide = new Glide(mood());
  glide.retarget(mood({ tension: 1 }), 4, 2);
  glide.retarget(mood({ tension: 0.4 }), 4, 2);
  assert.equal(glide.valueOf('tension', 6), 0.4);
  assert.equal(glide.target().tension, 0.4);
});

test('settled reports whether anything is still moving', () => {
  const glide = new Glide(mood());
  assert.equal(glide.settled(0), true);
  glide.retarget(mood({ space: 0.9 }), 1, 2);
  assert.equal(glide.settled(0.5), false);
  glide.at(2);
  assert.equal(glide.settled(2), false);
  glide.at(3);
  assert.equal(glide.settled(3), true);
});

test('boundary finds bar and phrase lines', () => {
  assert.equal(boundary(3.2, 'now'), 3.2);
  assert.equal(boundary(3.2, 'bar'), 4);
  assert.equal(boundary(4, 'bar'), 4, 'already on a line');
  assert.equal(boundary(3.2, 'phrase', 4), 4);
  assert.equal(boundary(4.1, 'phrase', 4), 8);
  assert.equal(boundary(8, 'phrase', 4), 8);
});

test('at() returns every control', () => {
  const glide = new Glide(mood());
  assert.deepEqual(Object.keys(glide.at(0)), CONTROLS);
});

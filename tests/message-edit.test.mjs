import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_EDIT_TEXTAREA_HEIGHT,
  MIN_EDIT_TEXTAREA_HEIGHT,
  computeEditTextareaMetrics,
} from '../src/components/messageEdit.ts';

test('computeEditTextareaMetrics enforces a comfortable minimum height for short messages', () => {
  const metrics = computeEditTextareaMetrics(24, 900);
  assert.equal(metrics.height, MIN_EDIT_TEXTAREA_HEIGHT);
  assert.equal(metrics.maxHeight, MAX_EDIT_TEXTAREA_HEIGHT);
  assert.equal(metrics.overflowY, 'hidden');
});

test('computeEditTextareaMetrics grows with content up to the desktop max height', () => {
  const medium = computeEditTextareaMetrics(210, 1080);
  assert.equal(medium.height, 210);
  assert.equal(medium.overflowY, 'hidden');

  const tall = computeEditTextareaMetrics(640, 1080);
  assert.equal(tall.height, MAX_EDIT_TEXTAREA_HEIGHT);
  assert.equal(tall.overflowY, 'auto');
});

test('computeEditTextareaMetrics caps height to half of short viewports with a 160px floor', () => {
  const laptop = computeEditTextareaMetrics(500, 600);
  assert.equal(laptop.maxHeight, 300);
  assert.equal(laptop.height, 300);
  assert.equal(laptop.overflowY, 'auto');

  const shortPhone = computeEditTextareaMetrics(400, 260);
  assert.equal(shortPhone.maxHeight, 160);
  assert.equal(shortPhone.height, 160);
  assert.equal(shortPhone.overflowY, 'auto');
});

test('computeEditTextareaMetrics handles invalid scroll heights safely', () => {
  const metrics = computeEditTextareaMetrics(Number.NaN, Number.NaN);
  assert.equal(metrics.height, MIN_EDIT_TEXTAREA_HEIGHT);
  assert.equal(metrics.maxHeight, MAX_EDIT_TEXTAREA_HEIGHT);
  assert.equal(metrics.overflowY, 'hidden');
});

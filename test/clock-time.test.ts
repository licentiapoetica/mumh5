import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTime } from '../src/core/clock-time.ts';

test('times read like a clock', () => {
  assert.deepEqual([0, 5.9, 65, 3661, -3, NaN].map(clockTime), ['0:00', '0:05', '1:05', '1:01:01', '0:00', '0:00']);
});

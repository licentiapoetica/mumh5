import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniqueBy } from '../src/core/unique.ts';

test('uniqueBy keeps the first entry for each key, in order', () => {
  const list = [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'a', n: 3 }, { id: '', n: 4 }, { id: '', n: 5 }];
  assert.deepEqual(uniqueBy(list, x => x.id), [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: '', n: 4 }]);
  assert.deepEqual(uniqueBy([], (x: string) => x), []);
});

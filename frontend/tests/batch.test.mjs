import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSequentialBatch } from '../src/batch.ts';

test('camera commands never overlap and preserve successes after a failure', async () => {
  let active = 0;
  let peak = 0;
  const visited = [];
  const result = await runSequentialBatch([1, 2, 3], async item => {
    active++; peak = Math.max(peak, active); visited.push(item);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (item === 2) throw new Error('Resource guard refused');
    return item * 10;
  });
  assert.equal(peak, 1);
  assert.deepEqual(visited, [1, 2, 3]);
  assert.deepEqual(result.succeeded, [10, 30]);
  assert.deepEqual(result.failed, [{ item: 2, message: 'Resource guard refused' }]);
});

test('empty camera list makes no requests', async () => {
  const result = await runSequentialBatch([], async () => { throw new Error('Unexpected request'); });
  assert.deepEqual(result, { succeeded: [], failed: [] });
});

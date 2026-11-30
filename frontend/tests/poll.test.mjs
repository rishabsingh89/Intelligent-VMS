import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { startPolling } from '../src/poll.ts';

test('slow polls never overlap and stopping cancels pending reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, finish, signal;
  const stop = startPolling(async s => {
    calls++; signal = s;
    await new Promise(resolve => { finish = resolve; });
  }, 10000, assert.fail);
  t.after(stop);
  t.mock.timers.tick(30000);
  assert.equal(calls, 1);
  finish(); await setImmediate();
  t.mock.timers.tick(10000);
  assert.equal(calls, 2);
  stop();
  assert.equal(signal.aborted, true);
  finish(); await setImmediate();
  t.mock.timers.tick(30000);
  assert.equal(calls, 2);
});

test('poll failures are reported and retried; cancellation errors are suppressed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, rejectPending;
  const errors = [];
  const stop = startPolling(async () => {
    calls++;
    if (calls === 1) throw new Error('Disconnected');
    await new Promise((_, reject) => { rejectPending = reject; });
  }, 10000, error => errors.push(error.message));
  t.after(stop);
  await setImmediate();
  assert.deepEqual(errors, ['Disconnected']);
  t.mock.timers.tick(10000);
  assert.equal(calls, 2);
  stop(); rejectPending(new Error('Aborted')); await setImmediate();
  assert.deepEqual(errors, ['Disconnected']);
  t.mock.timers.tick(30000);
  assert.equal(calls, 2);
});

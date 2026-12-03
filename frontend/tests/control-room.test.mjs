import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createControlRoom } from '../src/controlRoom.ts';

function fixture(t, mode = 'native') {
  const doc = new EventTarget();
  doc.fullscreenElement = null;
  doc.fullscreenEnabled = mode !== 'disabled';
  const workspace = {
    ownerDocument: doc,
    contains: element => element === workspace || element === camera,
  };
  const camera = {};
  const states = [], notices = [], stack = [];
  const change = element => {
    doc.fullscreenElement = element;
    doc.dispatchEvent(new Event('fullscreenchange'));
  };
  const enter = element => { stack.push(element); change(element); };
  doc.exitFullscreen = async () => { stack.pop(); change(stack.at(-1) ?? null); };
  if (mode !== 'unsupported') workspace.requestFullscreen = async () => {
    if (mode === 'rejected') throw new Error('Denied by browser');
    enter(workspace);
  };
  const controller = createControlRoom(workspace, value => states.push(value), message => notices.push(message));
  t.after(() => controller.dispose());
  const escape = () => {
    const event = new Event('keydown');
    Object.defineProperty(event, 'key', { value: 'Escape' });
    doc.dispatchEvent(event);
  };
  return { doc, workspace, camera, controller, states, notices, change, enter, escape };
}

test('nested camera fullscreen preserves control room until the workspace exits', async t => {
  const f = fixture(t);
  await f.controller.toggle();
  f.enter(f.camera);
  assert.equal(f.states.at(-1), true);
  f.escape();
  assert.equal(f.states.at(-1), true, 'native Escape is handled by the browser');
  await f.doc.exitFullscreen();
  assert.equal(f.doc.fullscreenElement, f.workspace);
  assert.equal(f.states.at(-1), true);
  await f.doc.exitFullscreen();
  assert.equal(f.states.at(-1), false);
});

test('explicit exit unwinds all owned fullscreen layers', async t => {
  const f = fixture(t);
  await f.controller.toggle();
  f.enter(f.camera);
  await f.controller.toggle();
  assert.equal(f.doc.fullscreenElement, null);
  assert.equal(f.states.at(-1), false);
});

for (const mode of ['unsupported', 'disabled', 'rejected']) {
  test(`${mode} fullscreen keeps an escapable in-page control room`, async t => {
    const f = fixture(t, mode);
    await f.controller.toggle();
    assert.equal(f.states.at(-1), true);
    assert.match(f.notices[0], /this tab/);
    f.enter(f.camera);
    await f.doc.exitFullscreen();
    assert.equal(f.states.at(-1), true, 'leaving a camera must preserve fallback mode');
    f.escape();
    assert.equal(f.states.at(-1), false);
    await f.controller.toggle();
    await f.controller.toggle();
    assert.equal(f.states.at(-1), false, 'exit button also works without native fullscreen');
  });
}

test('failed native exit leaves a working exit control and explains Escape', async t => {
  const f = fixture(t);
  await f.controller.toggle();
  f.doc.exitFullscreen = async () => { throw new Error('Denied'); };
  await f.controller.toggle();
  assert.equal(f.states.at(-1), true);
  assert.match(f.notices.at(-1), /Escape/);
});

test('rapid toggles do not request fullscreen twice; navigation cancels a pending entry', async t => {
  const f = fixture(t);
  let finish, calls = 0;
  f.workspace.requestFullscreen = () => {
    calls++;
    return new Promise(resolve => { finish = () => { f.enter(f.workspace); resolve(); }; });
  };
  const entry = f.controller.toggle();
  await f.controller.toggle();
  assert.equal(calls, 1);
  f.controller.dispose();
  const changes = f.states.length;
  finish();
  await entry;
  assert.equal(f.doc.fullscreenElement, null);
  assert.equal(f.states.length, changes, 'no state writes after disposal');
});

test('cleanup does not exit fullscreen belonging to another view', async t => {
  const f = fixture(t);
  await f.controller.toggle();
  const other = {};
  f.change(other);
  assert.equal(f.states.at(-1), false);
  f.controller.dispose();
  assert.equal(f.doc.fullscreenElement, other);
});

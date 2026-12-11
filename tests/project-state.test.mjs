import test from 'node:test';
import assert from 'node:assert/strict';
import { createSelectionScope, mergeCanvasSnapshot } from '../src/project-state.mjs';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('late project reads cannot overwrite a newly selected project, including switching back', async () => {
  const scope = createSelectionScope();
  scope.selectProject('a');
  const old = scope.capture('assets');
  const slow = deferred();
  let visible = ['b-image'];
  const reading = slow.promise.then(value => { if (scope.isCurrent(old)) visible = value; });
  scope.selectProject('b');
  scope.selectProject('a');
  slow.resolve(['old-a-image']);
  await reading;
  assert.deepEqual(visible, ['b-image']);
});

test('late shot or whitebox reads cannot replace another shot or a newer read of the same shot', async () => {
  const scope = createSelectionScope();
  scope.selectProject('a');
  scope.selectShot('first');
  const first = scope.capture('detail', true);
  scope.selectShot('second');
  const second = scope.capture('detail', true);
  const newer = scope.capture('detail', true);
  assert.equal(scope.isCurrent(first), false);
  assert.equal(scope.isCurrent(second), false);
  assert.equal(scope.isCurrent(newer), true);
  scope.selectShot(null);
  assert.equal(scope.isCurrent(newer), false);
});

test('a poll started before a delete cannot put the archived image back after the edit completes', async () => {
  const scope = createSelectionScope();
  scope.selectProject('a');
  const token = scope.capture('detail', true);
  const poll = deferred();
  let assets = ['archived-image'];
  const pending = poll.promise.then(value => { if (scope.isCurrent(token)) assets = value; });
  scope.invalidateReads();
  assets = [];
  poll.resolve(['archived-image']);
  await pending;
  assert.deepEqual(assets, []);
});

test('partial source failures retain known canvas data without retaining deleted shots or hiding errors', () => {
  const previous = { project: { id: 'a' }, assets: [{ id: 'old' }], shots: [
    { id: 'one', box: { revision: 3 }, sequence: { id: 'seq' }, jobs: [{ id: 'video' }], wan3Jobs: [{ id: 'wan' }] },
    { id: 'deleted' },
  ] };
  const incoming = { project: { id: 'a' }, assets: [{ id: 'new' }], shots: [
    { id: 'one', box: null, sequence: null, jobs: [], wan3Jobs: [], errors: { box: 'offline', sequence: 'offline', wan3Jobs: 'offline' } },
  ] };
  const next = mergeCanvasSnapshot(previous, incoming);
  assert.equal(next.shots.length, 1);
  assert.deepEqual(next.shots[0].box, { revision: 3 });
  assert.deepEqual(next.shots[0].sequence, { id: 'seq' });
  assert.deepEqual(next.shots[0].jobs, []);
  assert.deepEqual(next.shots[0].wan3Jobs, [{ id: 'wan' }]);
  assert.equal(next.shots[0].errors.box, 'offline');
  assert.deepEqual(next.assets, [{ id: 'new' }]);
  assert.equal(mergeCanvasSnapshot(previous, { ...incoming, project: { id: 'b' } }).shots[0].box, null);
});

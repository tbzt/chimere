import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History } from '../src/history.js';

test('undo and redo walk the states back and forth', () => {
  const h = new History();
  h.reset('a');
  assert.ok(!h.canUndo && !h.canRedo);
  assert.ok(h.commit('b'));
  assert.ok(h.commit('c'));
  assert.ok(!h.commit('c'), 'no change, no step');
  assert.equal(h.undo(), 'b');
  assert.equal(h.undo(), 'a');
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), 'b');
  assert.equal(h.redo(), 'c');
  assert.equal(h.redo(), null);
});

test('a new edit after undo drops the redo branch', () => {
  const h = new History();
  h.reset('a');
  h.commit('b');
  h.undo();
  h.commit('x');
  assert.ok(!h.canRedo);
  assert.equal(h.undo(), 'a');
});

test('edits with the same key close in time merge into one step', () => {
  const h = new History({ mergeMs: 1000 });
  h.reset('v0');
  h.commit('v1', 'vol', 0);
  h.commit('v2', 'vol', 500);
  h.commit('v3', 'vol', 1200); // 700 ms after the previous one: still merged
  assert.equal(h.undo(), 'v0');
  h.redo();
  h.commit('v4', 'vol', 5000); // pause: new step
  assert.equal(h.undo(), 'v3');
  // A different key, or no key, never merges.
  h.commit('p1', 'pan', 6000);
  h.commit('p2', 'vol', 6100);
  h.commit('n1', null, 6200);
  h.commit('n2', null, 6300);
  assert.deepEqual([h.undo(), h.undo(), h.undo()], ['n1', 'p2', 'p1']);
});

test('undo breaks a merge, rebase adds no step, the stack is bounded', () => {
  const h = new History({ limit: 3 });
  h.reset('a');
  h.commit('b', 'k', 0);
  h.undo();
  h.commit('c', 'k', 10);
  assert.equal(h.undo(), 'a');
  h.rebase('a2');
  assert.ok(!h.canUndo);
  for (const s of ['1', '2', '3', '4', '5']) h.commit(s);
  assert.deepEqual([h.undo(), h.undo(), h.undo(), h.undo()], ['4', '3', '2', null]);
});

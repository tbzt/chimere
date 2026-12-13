import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newProject,
  newLane,
  newClip,
  beatToSec,
  secToBeat,
  clipSpan,
  projectDuration,
  snapBeat,
  clipGainAt,
  clipEnvelope,
  laneAudible,
  sourcesOf,
  moveClipToLane,
  removeClip,
  findClip,
  cloneProject,
} from '../src/project.js';

function sample() {
  const p = newProject('Test', 120);
  const a = newLane('A');
  const b = newLane('B');
  a.clips.push(newClip({ songId: 's1', stem: 'vocals', start: 4, length: 10 }));
  b.clips.push(newClip({ songId: 's2', stem: 'instrumental', start: 0, length: 30 }));
  b.clips.push(newClip({ songId: 's1', stem: 'vocals', start: 64, length: 5 }));
  p.lanes.push(a, b);
  return p;
}

test('beats and seconds at the project tempo', () => {
  const p = newProject('x', 120);
  assert.equal(beatToSec(p, 4), 2);
  assert.equal(secToBeat(p, 3), 6);
});

test('clip span and project duration', () => {
  const p = sample();
  assert.deepEqual(clipSpan(p, p.lanes[0].clips[0]), { at: 2, end: 12 });
  // Last clip: start 64 beats = 32 s, length 5 → 37 s.
  assert.equal(projectDuration(p), 37);
  assert.equal(projectDuration(newProject()), 0);
});

test('snapping to bars, beats, or not at all', () => {
  assert.equal(snapBeat(5.4, 'bar'), 4);
  assert.equal(snapBeat(6.1, 'bar'), 8);
  assert.equal(snapBeat(5.4, 'beat'), 5);
  assert.equal(snapBeat(5.4, 'off'), 5.4);
  assert.equal(snapBeat(-1.2, 'beat'), 0);
  assert.equal(snapBeat(5, 'bar', 3), 6);
});

test('clip gain follows linear fades', () => {
  const c = { gain: 0.8, length: 10, fadeIn: 2, fadeOut: 4 };
  assert.equal(clipGainAt(c, 0), 0);
  assert.ok(Math.abs(clipGainAt(c, 1) - 0.4) < 1e-9);
  assert.equal(clipGainAt(c, 5), 0.8);
  assert.ok(Math.abs(clipGainAt(c, 8) - 0.4) < 1e-9);
  assert.equal(clipGainAt(c, 10), 0);
  assert.equal(clipGainAt(c, 11), 0);
});

test('fades longer than the clip are scaled down to fit', () => {
  const c = { gain: 1, length: 4, fadeIn: 4, fadeOut: 4 };
  assert.equal(clipGainAt(c, 2), 1);
  assert.deepEqual(clipEnvelope(c), [
    [0, 0],
    [2, 1],
    [4, 0],
  ]);
});

test('envelope without fades is flat', () => {
  assert.deepEqual(clipEnvelope({ gain: 0.5, length: 3, fadeIn: 0, fadeOut: 0 }), [
    [0, 0.5],
    [3, 0.5],
  ]);
});

test('solo overrides mute', () => {
  const p = sample();
  const [a, b] = p.lanes;
  assert.ok(laneAudible(p, a) && laneAudible(p, b));
  a.muted = true;
  assert.ok(!laneAudible(p, a));
  b.solo = true;
  assert.ok(!laneAudible(p, a) && laneAudible(p, b));
  a.solo = true;
  assert.ok(laneAudible(p, a));
});

test('sources are listed once', () => {
  assert.deepEqual(sourcesOf(sample()).sort(), ['s1:vocals', 's2:instrumental']);
});

test('moving and removing clips', () => {
  const p = sample();
  const id = p.lanes[0].clips[0].id;
  moveClipToLane(p, id, p.lanes[1].id);
  assert.equal(p.lanes[0].clips.length, 0);
  assert.equal(findClip(p, id).lane, p.lanes[1]);
  removeClip(p, id);
  assert.equal(findClip(p, id), null);
  assert.equal(p.lanes[1].clips.length, 2);
});

test('projects survive a JSON round trip', () => {
  const p = sample();
  assert.deepEqual(cloneProject(p), p);
});

test('a following clip is stretched to the project tempo', async () => {
  const { clipRate, needsRender, renderKey, MIN_RATE, normalizeProject } = await import('../src/project.js');
  const p = newProject('x', 120);
  const c = newClip({ songId: 's', stem: 'vocals', start: 0, length: 12, sourceBpm: 100 });
  assert.equal(clipRate(p, c), 1.2);
  // 12 s of source at ×1.2 → 10 s on the timeline.
  assert.deepEqual(clipSpan(p, c), { at: 0, end: 10 });
  assert.ok(needsRender(p, c));
  assert.equal(renderKey(p, c), 's:vocals:1.2000:0:|default');
  c.semitones = 2;
  p.stretchPreset = 'voice';
  assert.equal(renderKey(p, c), 's:vocals:1.2000:2:f|voice');
  c.semitones = 0;
  c.follow = false;
  assert.equal(clipRate(p, c), 1);
  assert.ok(!needsRender(p, c));
  c.semitones = -2;
  assert.ok(needsRender(p, c));
  // Unknown source tempo: original speed. Extreme ratios are clamped.
  const d = newClip({ songId: 's', stem: 'bass', length: 5 });
  assert.equal(clipRate(p, d), 1);
  d.sourceBpm = 400;
  // 400 / 2 = 200 is still far: 120 / 200 = 0.6.
  assert.ok(Math.abs(clipRate(p, d) - 0.6) < 1e-9 && clipRate(p, d) >= MIN_RATE);
  // Projects saved before these fields existed are completed.
  const old = { lanes: [{ clips: [{ id: 'x' }] }] };
  normalizeProject(old);
  assert.deepEqual(
    [old.lanes[0].clips[0].follow, old.lanes[0].clips[0].semitones, old.lanes[0].clips[0].formants, old.key, old.stretchPreset],
    [true, 0, true, null, 'default'],
  );
});

test('double and half time are used when closer', async () => {
  const { clipRate, clipTempoRatio } = await import('../src/project.js');
  const p = newProject('x', 75.4);
  const fast = newClip({ songId: 's', stem: 'vocals', length: 10, sourceBpm: 141.6 });
  // 141.6 played as 70.8 → 75.4 / 70.8 ≈ +6.5 % (not −46.8 %).
  assert.ok(Math.abs(clipRate(p, fast) - 75.4 / 70.8) < 1e-9);
  assert.equal(clipTempoRatio(p, fast), 2);
  const slow = newClip({ songId: 's', stem: 'vocals', length: 10, sourceBpm: 70 });
  const q = newProject('y', 128);
  assert.ok(Math.abs(clipRate(q, slow) - 64 / 70) < 1e-9);
  assert.equal(clipTempoRatio(q, slow), 0.5);
  const same = newClip({ songId: 's', stem: 'vocals', length: 10, sourceBpm: 120 });
  assert.equal(clipTempoRatio(newProject('z', 126), same), 1);
});

test('duplicated projects get new ids and keep their content', async () => {
  const { duplicateProject } = await import('../src/project.js');
  const p = sample();
  const d = duplicateProject(p);
  assert.notEqual(d.id, p.id);
  assert.equal(d.name, 'Test (copie)');
  assert.equal(d.lanes.length, 2);
  assert.notEqual(d.lanes[0].id, p.lanes[0].id);
  assert.notEqual(d.lanes[0].clips[0].id, p.lanes[0].clips[0].id);
  assert.equal(d.lanes[1].clips[1].start, 64);
  d.lanes[0].clips[0].gain = 0.1;
  assert.equal(p.lanes[0].clips[0].gain, 1);
});

test('export file names', async () => {
  const { exportFileName } = await import('../src/project.js');
  assert.equal(exportFileName('Daft / Punk: "One more"?'), 'Daft Punk One more.wav');
  assert.equal(exportFileName('  '), 'Mashup.wav');
  assert.equal(exportFileName('..cache'), 'cache.wav');
});

test('clips move together, keeping their shape', async () => {
  const { moveClips } = await import('../src/project.js');
  const p = sample();
  const [a, b] = p.lanes;
  const c1 = a.clips[0]; // start 4, lane 0
  const c2 = b.clips[1]; // start 64, lane 1
  moveClips(p, [c1.id, c2.id], -8); // clamped to −4: c1 reaches 0
  assert.deepEqual([c1.start, c2.start], [0, 60]);
  assert.ok(!moveClips(p, [c1.id, c2.id], 0, 1), 'c2 would leave the last lane');
  assert.equal(findClip(p, c1.id).lane, a);
  assert.ok(moveClips(p, [c1.id], 2, 1));
  assert.equal(findClip(p, c1.id).lane, b);
  assert.equal(c1.start, 2);
  assert.ok(!moveClips(p, ['nope'], 1));
});

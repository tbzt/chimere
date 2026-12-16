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

test('trimming keeps the audio in place and stays inside the source', async () => {
  const { trimClip, clipBeats } = await import('../src/project.js');
  const p = newProject('x', 120); // 1 beat = 0.5 s
  const c = newClip({ songId: 's', stem: 'vocals', start: 4, offset: 2, length: 10 });
  trimClip(p, c, 'start', 6, 30); // 1 s later: offset +1 s
  assert.deepEqual([c.start, c.offset, c.length], [6, 3, 9]);
  trimClip(p, c, 'start', 0, 30); // can't go before the start of the source
  assert.deepEqual([c.start, c.offset, c.length], [0, 0, 12]);
  trimClip(p, c, 'end', 8, 30);
  assert.equal(c.length, 4);
  trimClip(p, c, 'end', 200, 30); // clamped to the source
  assert.equal(c.length, 30);
  trimClip(p, c, 'end', -5, 30);
  assert.ok(c.length > 0);
  // A stretched clip (×1.2): 1 beat on the timeline = 0.6 s of source.
  const d = newClip({ songId: 's', stem: 'vocals', start: 0, length: 12, sourceBpm: 100 });
  trimClip(p, d, 'end', 10, 60);
  assert.ok(Math.abs(d.length - 6) < 1e-9);
  assert.ok(Math.abs(clipBeats(p, d).end - 10) < 1e-9);
});

test('splitting at a time gives two seamless clips', async () => {
  const { splitClip } = await import('../src/project.js');
  const p = newProject('x', 120);
  const lane = newLane('A');
  const c = newClip({ songId: 's', stem: 'vocals', start: 4, offset: 1, length: 10 });
  c.fadeIn = 0.5;
  c.fadeOut = 2;
  lane.clips.push(c);
  p.lanes.push(lane);
  const r = splitClip(p, c.id, 5); // clip starts at 2 s: 3 s in
  assert.deepEqual([c.length, c.fadeIn, c.fadeOut], [3, 0.5, 0]);
  assert.deepEqual([r.start, r.offset, r.length, r.fadeIn, r.fadeOut], [10, 4, 7, 0, 2]);
  assert.equal(lane.clips[1], r);
  assert.equal(splitClip(p, c.id, 2), null, 'at the edge');
  assert.equal(splitClip(p, c.id, 30), null, 'outside');
});

test('copy, paste and duplicate keep lanes and relative positions', async () => {
  const { copyClips, pasteClips, duplicateClips } = await import('../src/project.js');
  const p = sample(); // lane A: vocals at 4 (10 s = 20 beats); lane B: 0 (30 s), 64 (5 s)
  const [a, b] = p.lanes;
  const board = copyClips(p, [a.clips[0].id, b.clips[1].id]);
  assert.equal(board.span, 74 - 4);
  const ids = pasteClips(p, board, 100);
  assert.equal(ids.length, 2);
  assert.deepEqual([findClip(p, ids[0]).lane, findClip(p, ids[0]).clip.start], [a, 100]);
  assert.deepEqual([findClip(p, ids[1]).lane, findClip(p, ids[1]).clip.start], [b, 160]);
  assert.notEqual(ids[0], a.clips[0].id);
  // In another project: same lane positions, then new lanes.
  const q = newProject('y', 120);
  q.lanes.push(newLane('Seule'));
  pasteClips(q, board, 0);
  assert.equal(q.lanes.length, 2);
  assert.equal(q.lanes[1].name, 'B');
  // Duplicate: right after the end of the group.
  const dup = duplicateClips(p, [a.clips[0].id]);
  assert.equal(findClip(p, dup[0]).clip.start, 24);
});

test('a loop repeats a clip end to end, the last copy cut to fit', async () => {
  const { loopClip } = await import('../src/project.js');
  const p = newProject('x', 120);
  const lane = newLane('A');
  const c = newClip({ songId: 's', stem: 'drums', start: 0, length: 2 }); // 4 beats
  lane.clips.push(c);
  p.lanes.push(lane);
  const ids = loopClip(p, c.id, 14);
  assert.deepEqual(ids.map((id) => findClip(p, id).clip.start), [4, 8, 12]);
  assert.deepEqual(ids.map((id) => findClip(p, id).clip.length), [2, 2, 1]);
  assert.deepEqual(loopClip(p, c.id, 3), []);
});

test('pieces of one clip join back, others do not', async () => {
  const { splitClip, mergeClips, trimClip } = await import('../src/project.js');
  const p = newProject('x', 120);
  const lane = newLane('A');
  const c = newClip({ songId: 's', stem: 'vocals', start: 0, offset: 0, length: 12 });
  c.fadeOut = 1;
  lane.clips.push(c);
  p.lanes.push(lane);
  const r = splitClip(p, c.id, 4);
  const r2 = splitClip(p, r.id, 8);
  // Gap: trim the middle piece; joining fills it back.
  trimClip(p, r, 'end', 12, 60); // 4 s → 6 s on the timeline
  const other = newClip({ songId: 's', stem: 'vocals', start: 30, offset: 0, length: 2 }); // not aligned
  lane.clips.push(other);
  const res = mergeClips(p, [c.id, r.id, r2.id, other.id]);
  assert.deepEqual(res, { kept: [c.id], removed: 2 });
  assert.deepEqual([lane.clips.length, c.length, c.fadeOut], [2, 12, 1]);
  // Different settings: no join.
  const s2 = splitClip(p, c.id, 6);
  s2.gain = 0.5;
  assert.deepEqual(mergeClips(p, [c.id, s2.id]), { kept: [], removed: 0 });
});

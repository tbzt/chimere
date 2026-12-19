import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newProject,
  newLane,
  newClip,
  fadeCurve,
  clipGainAt,
  clipEnvelope,
  clipFilterEnvelope,
  clipAutomation,
  autoValueAt,
  addAutoPoint,
  moveAutoPoint,
  removeAutoPoint,
  setFilter,
  filterFreq,
  filterValue,
  splitClip,
  loopClip,
  mergeClips,
  normalizeProject,
  FADE_STEPS,
} from '../src/project.js';
import { Limiter, limitSignal, LIMITER_CEILING } from '../src/limiter.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('fade shapes go from 0 to 1', () => {
  for (const s of ['linear', 'equal', 'slow', 'scurve']) {
    near(fadeCurve(s, 0), 0);
    near(fadeCurve(s, 1), 1);
  }
  near(fadeCurve('equal', 0.5), Math.SQRT1_2);
  near(fadeCurve('slow', 0.5), 0.25);
  near(fadeCurve('scurve', 0.5), 0.5);
  near(fadeCurve('linear', 2), 1);
});

test('curved fades are followed with FADE_STEPS segments', () => {
  const c = { gain: 1, length: 10, fadeIn: 2, fadeOut: 4, fadeInShape: 'equal', fadeOutShape: 'linear' };
  const env = clipEnvelope(c);
  // 0, 16 fade-in points (last = 2), fade-out start 6, end 10.
  assert.equal(env.length, 1 + FADE_STEPS + 2);
  near(clipGainAt(c, 1), Math.SQRT1_2);
  near(clipGainAt(c, 8), 0.5);
  for (const [t, g] of env) near(g, clipGainAt(c, t));
});

test('automation values are linear between points and held outside', () => {
  const pts = [
    [2, 0.5],
    [4, 1],
  ];
  assert.equal(autoValueAt([], 3, 1), 1);
  assert.equal(autoValueAt(pts, 0, 1), 0.5);
  near(autoValueAt(pts, 3, 1), 0.75);
  assert.equal(autoValueAt(pts, 9, 1), 1);
  assert.equal(autoValueAt([[1, 0.2]], 9, 1), 0.2);
});

test('volume automation multiplies the gain and adds breakpoints', () => {
  const gain = [
    [-1, 1],
    [5, 0],
  ];
  const c = { gain: 0.8, length: 10, fadeIn: 0, fadeOut: 0, auto: { gain, hp: [], lp: [] } };
  const env = clipEnvelope(c);
  assert.deepEqual(
    env.map(([t]) => t),
    [0, 5, 10],
  );
  near(clipGainAt(c, 2), 0.8 * (1 - 3 / 6));
  assert.equal(clipGainAt(c, 7), 0);
});

test('automation follows the source: clip time = (source second − offset) / rate', () => {
  const p = newProject('A', 120);
  const c = newClip({ songId: 's', stem: 'vocals', length: 8, offset: 10, sourceBpm: 100 });
  c.auto.gain = [[12, 0.5]];
  const rate = 120 / 100;
  assert.deepEqual(clipAutomation(p, c).gain, [[2 / rate, 0.5]]);
});

test('filters: no point or an open value is off; cutoff on a log scale', () => {
  near(filterFreq(0), 20);
  near(filterFreq(1), 20000, 1e-6);
  near(filterFreq(0.5), Math.sqrt(20 * 20000), 1e-6);
  near(filterValue(632.4555320336759), 0.5);
  const c = newClip({ songId: 's', stem: 'drums', length: 4, offset: 1 });
  assert.equal(clipFilterEnvelope({ ...c, auto: { hp: [] } }, 'hp'), null);
  setFilter(c, 'lp', 1);
  assert.deepEqual(c.auto.lp, []);
  setFilter(c, 'hp', 0.5);
  assert.deepEqual(c.auto.hp, [[1, 0.5]]);
  const env = clipFilterEnvelope({ length: 4, auto: { lp: [[1, 0], [3, 1]] } }, 'lp');
  assert.deepEqual(
    env.map(([t]) => t),
    [0, 1, 3, 4],
  );
  near(env[0][1], 20);
  near(env[3][1], 20000, 1e-6);
});

test('automation points stay in time order', () => {
  const c = newClip({ songId: 's', stem: 'bass', length: 10 });
  addAutoPoint(c, 'gain', 5, 0.5);
  addAutoPoint(c, 'gain', 1, 2);
  assert.equal(addAutoPoint(c, 'gain', 3, 0.1), 1);
  assert.deepEqual(c.auto.gain, [
    [1, 1],
    [3, 0.1],
    [5, 0.5],
  ]);
  moveAutoPoint(c, 'gain', 1, 9, -1); // can't pass the next point
  assert.deepEqual(c.auto.gain[1], [5, 0]);
  removeAutoPoint(c, 'gain', 0);
  assert.equal(c.auto.gain.length, 2);
});

test('split and loop copy the automation (not shared), and merge needs it equal', () => {
  const p = newProject('A', 120);
  const lane = newLane('L');
  const c = newClip({ songId: 's', stem: 'other', length: 4 });
  c.auto.gain = [
    [0, 1],
    [4, 0],
  ];
  c.fadeOutShape = 'equal';
  lane.clips.push(c);
  p.lanes.push(lane);
  const right = splitClip(p, c.id, 2);
  assert.notEqual(right.auto, c.auto);
  assert.deepEqual(right.auto, c.auto);
  const { kept } = mergeClips(p, [c.id, right.id]);
  assert.deepEqual(kept, [c.id]);
  assert.equal(c.fadeOutShape, 'equal');
  const right2 = splitClip(p, c.id, 1);
  right2.auto.gain[0][1] = 0.5;
  assert.equal(c.auto.gain[0][1], 1);
  assert.deepEqual(mergeClips(p, [c.id, right2.id]).kept, []);
  const ids = loopClip(p, c.id, 8);
  const copy = lane.clips.find((x) => x.id === ids[0]);
  assert.notEqual(copy.auto, c.auto);
});

test('older projects get the new fields', () => {
  const p = { lanes: [{ clips: [{ id: 'c' }] }] };
  normalizeProject(p);
  assert.equal(p.limiter, true);
  assert.deepEqual(p.lanes[0].clips[0].auto, { gain: [], hp: [], lp: [] });
  assert.equal(p.lanes[0].clips[0].fadeInShape, 'linear');
});

test('limiter: no sample above the ceiling, quiet signal untouched, aligned', () => {
  const sr = 44100;
  const n = sr;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const loud = i > n / 2 && i < (3 * n) / 4 ? 3 : 0.3;
    l[i] = loud * Math.sin((2 * Math.PI * 220 * i) / sr);
    r[i] = loud * Math.sin((2 * Math.PI * 330 * i) / sr);
  }
  const [ol, or] = limitSignal(l, r, sr);
  assert.equal(ol.length, n);
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ol[i]), Math.abs(or[i]));
  assert.ok(peak <= LIMITER_CEILING + 1e-6, `peak ${peak}`);
  // Before the loud part, the signal comes out unchanged and on time.
  for (let i = 0; i < n / 2 - 1000; i += 97) near(ol[i], l[i], 1e-6);
  // The gain never jumps: no step larger than the signal could make.
  let maxStep = 0;
  for (let i = 1; i < n; i++) maxStep = Math.max(maxStep, Math.abs(ol[i] - ol[i - 1]));
  assert.ok(maxStep < 0.1, `step ${maxStep}`);
});

test('limiter gives the same samples in small blocks as in one block', () => {
  const sr = 44100;
  const n = 5000;
  const make = () => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = 2 * Math.sin(i / 7) * Math.sin(i / 900);
    return a;
  };
  const l1 = make();
  const r1 = make();
  new Limiter(sr).process(l1, r1);
  const l2 = make();
  const r2 = make();
  const lim = new Limiter(sr);
  for (let i = 0; i < n; i += 128) lim.process(l2.subarray(i, i + 128), r2.subarray(i, i + 128));
  assert.deepEqual(l1, l2);
  assert.ok(lim.takeMinGain() < 0.5);
  assert.equal(lim.takeMinGain(), 1);
});

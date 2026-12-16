// Mashup project model. Pure functions (no DOM, no Web Audio), unit-tested.
//
// project = {
//   id, name, bpm, beatsPerBar, createdAt, updatedAt,
//   lanes: [{ id, name, volume, muted, solo, clips: [clip] }],
// }
// clip = {
//   id, songId, stem,         // source: a track of a song in the library
//   start,                    // position on the timeline, in beats (project grid)
//   offset, length,           // part of the source used, in source seconds
//   gain, pan, fadeIn, fadeOut,
//   sourceBpm,                // tempo of the source song (analysis), or null
//   follow,                   // time-stretch to the project tempo
//   semitones,                // transposition, −12…+12
// }
// A following clip plays at rate = project.bpm / sourceBpm (clamped to
// MIN_RATE…MAX_RATE); its length on the timeline is its source length / rate.

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;
/** Beyond this tempo change, artefacts become audible (especially on vocals). */
export const RATE_WARNING = 0.08;

export const STEM_NAMES = ['vocals', 'drums', 'bass', 'other', 'instrumental', 'original'];

let counter = 0;
export const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function newProject(name = 'Nouveau mashup', bpm = 120) {
  const now = Date.now();
  return {
    id: newId('p'),
    name,
    bpm,
    beatsPerBar: 4,
    key: null,
    stretchPreset: 'default',
    createdAt: now,
    updatedAt: now,
    lanes: [],
  };
}

export function newLane(name) {
  return { id: newId('l'), name, volume: 1, muted: false, solo: false, clips: [] };
}

export function newClip({ songId, stem, start = 0, length, offset = 0, sourceBpm = null }) {
  return {
    id: newId('c'),
    songId,
    stem,
    start,
    offset,
    length,
    gain: 1,
    pan: 0,
    fadeIn: 0,
    fadeOut: 0,
    sourceBpm,
    follow: true,
    semitones: 0,
    formants: true,
  };
}

/** Fill fields added after a project was saved (older versions). */
export function normalizeProject(project) {
  for (const lane of project.lanes) {
    for (const c of lane.clips) {
      c.sourceBpm ??= null;
      c.follow ??= true;
      c.semitones ??= 0;
      c.formants ??= true;
    }
  }
  project.key ??= null;
  project.stretchPreset ??= 'default';
  return project;
}

/**
 * Playback rate of a clip (1 = original speed). The source tempo, its double
 * or its half is matched to the project tempo, whichever needs the smallest
 * change (a 140 BPM track goes over a 72 BPM project in double time).
 */
export function clipRate(project, clip) {
  if (!clip.follow || !(clip.sourceBpm > 0)) return 1;
  const base = project.bpm / clip.sourceBpm;
  const candidates = [base, base * 2, base / 2];
  const r = candidates.reduce((a, b) => (Math.abs(Math.log(b)) < Math.abs(Math.log(a)) ? b : a));
  return Math.min(MAX_RATE, Math.max(MIN_RATE, r));
}

/** 1, 2 (source felt in double time) or 0.5 (half time): how the clip is matched. */
export function clipTempoRatio(project, clip) {
  if (!clip.follow || !(clip.sourceBpm > 0)) return 1;
  const r = clipRate(project, clip) / (project.bpm / clip.sourceBpm);
  return Math.round(r * 2) / 2 === 2 ? 2 : Math.round(r * 2) / 2 === 0.5 ? 0.5 : 1;
}

/** Does this clip need a pre-rendered (stretched or transposed) version? */
export function needsRender(project, clip) {
  return Math.abs(clipRate(project, clip) - 1) > 1e-4 || clip.semitones !== 0;
}

/**
 * Key of the clip's render cache: "source:stem:rate:semitones:formants|preset".
 * The part before "|" identifies the audio; the preset only changes quality.
 */
export function renderKey(project, clip) {
  const formants = clip.semitones !== 0 && clip.formants ? 'f' : '';
  return `${clip.songId}:${clip.stem}:${clipRate(project, clip).toFixed(4)}:${clip.semitones}:${formants}|${project.stretchPreset}`;
}

export const secPerBeat = (project) => 60 / project.bpm;
export const beatToSec = (project, beat) => beat * secPerBeat(project);
export const secToBeat = (project, sec) => sec / secPerBeat(project);

/** Clip span on the timeline, in seconds. */
export function clipSpan(project, clip) {
  const at = beatToSec(project, clip.start);
  return { at, end: at + clip.length / clipRate(project, clip) };
}

/** End of the last clip, in seconds. */
export function projectDuration(project) {
  let end = 0;
  for (const lane of project.lanes) for (const c of lane.clips) end = Math.max(end, clipSpan(project, c).end);
  return end;
}

/**
 * Snap a position in beats to the grid: 'bar', 'beat', or 'off'.
 * Never returns a negative position.
 */
export function snapBeat(beat, grid, beatsPerBar = 4) {
  const step = grid === 'bar' ? beatsPerBar : grid === 'beat' ? 1 : 0;
  const b = step ? Math.round(beat / step) * step : beat;
  return Math.max(0, b);
}

/**
 * Gain of a clip at `t` seconds into the clip (fades are linear, and are
 * shortened to fit when fadeIn + fadeOut exceeds the clip length).
 */
export function clipGainAt(clip, t) {
  const L = clip.length;
  if (t < 0 || t > L) return 0;
  let fi = Math.max(0, clip.fadeIn);
  let fo = Math.max(0, clip.fadeOut);
  if (fi + fo > L) {
    const k = L / (fi + fo);
    fi *= k;
    fo *= k;
  }
  let g = clip.gain;
  if (fi > 0 && t < fi) g *= t / fi;
  if (fo > 0 && t > L - fo) g *= (L - t) / fo;
  return g;
}

/** Fade breakpoints of a clip, in seconds into the clip: [[t, gain], …]. */
export function clipEnvelope(clip) {
  const L = clip.length;
  const pts = new Set([0, L]);
  let fi = Math.max(0, clip.fadeIn);
  let fo = Math.max(0, clip.fadeOut);
  if (fi + fo > L) {
    const k = L / (fi + fo);
    fi *= k;
    fo *= k;
  }
  if (fi > 0) pts.add(fi);
  if (fo > 0) pts.add(L - fo);
  return [...pts].sort((a, b) => a - b).map((t) => [t, clipGainAt(clip, t)]);
}

/** Is a lane heard, given solo/mute of all lanes? */
export function laneAudible(project, lane) {
  const anySolo = project.lanes.some((l) => l.solo);
  return anySolo ? lane.solo : !lane.muted;
}

/** Source keys "songId:stem" used by the project. */
export function sourcesOf(project) {
  const keys = new Set();
  for (const lane of project.lanes) for (const c of lane.clips) keys.add(`${c.songId}:${c.stem}`);
  return [...keys];
}

/** Find a clip and its lane. */
export function findClip(project, clipId) {
  for (const lane of project.lanes) {
    const clip = lane.clips.find((c) => c.id === clipId);
    if (clip) return { lane, clip };
  }
  return null;
}

/** Move a clip to another lane (same position). */
export function moveClipToLane(project, clipId, laneId) {
  const found = findClip(project, clipId);
  const target = project.lanes.find((l) => l.id === laneId);
  if (!found || !target || found.lane === target) return;
  found.lane.clips = found.lane.clips.filter((c) => c.id !== clipId);
  target.clips.push(found.clip);
}

/**
 * Move clips together by `beats` and by `lanes` (offset in the lane order).
 * The group keeps its shape: the shift is clamped so no clip goes before 0,
 * and a lane offset that would push any clip out of the lanes is ignored.
 * @returns {boolean} whether the clips changed lanes
 */
export function moveClips(project, ids, beats, lanes = 0) {
  const items = ids.map((id) => findClip(project, id)).filter(Boolean);
  if (!items.length) return false;
  const shift = Math.max(beats, -Math.min(...items.map((f) => f.clip.start)));
  for (const { clip } of items) clip.start = Math.max(0, clip.start + shift);
  if (!lanes) return false;
  const targets = items.map((f) => project.lanes.indexOf(f.lane) + lanes);
  if (!targets.every((i) => i >= 0 && i < project.lanes.length)) return false;
  items.forEach((f, k) => moveClipToLane(project, f.clip.id, project.lanes[targets[k]].id));
  return true;
}

// --- Editing: trim, split, copy / paste, duplicate, loop ---

/** Shortest clip an edit can leave, in source seconds. */
export const MIN_CLIP = 0.05;

/** Timeline span of a clip in beats: { start, end }. */
export function clipBeats(project, clip) {
  const { end } = clipSpan(project, clip);
  return { start: clip.start, end: secToBeat(project, end) };
}

/**
 * Move one edge of a clip to `beat` (timeline). The left edge also moves the
 * start in the source, so the audio stays in place; the right edge changes
 * the length only. The clip never extends past its source.
 * @param {'start'|'end'} edge
 * @param {number} sourceDuration seconds of audio available in the source
 */
export function trimClip(project, clip, edge, beat, sourceDuration = Infinity) {
  const rate = clipRate(project, clip);
  const atSec = beatToSec(project, clip.start);
  if (edge === 'end') {
    const len = (beatToSec(project, beat) - atSec) * rate;
    clip.length = Math.min(sourceDuration - clip.offset, Math.max(MIN_CLIP, len));
    return;
  }
  const srcEnd = clip.offset + clip.length;
  const want = clip.offset + (beatToSec(project, Math.max(0, beat)) - atSec) * rate;
  const offset = Math.min(srcEnd - MIN_CLIP, Math.max(0, want));
  clip.start = Math.max(0, secToBeat(project, atSec + (offset - clip.offset) / rate));
  clip.offset = offset;
  clip.length = srcEnd - offset;
}

/**
 * Split a clip at `sec` (timeline seconds). The left part keeps the fade-in,
 * the right part the fade-out; no fade at the cut, so playback is seamless.
 * @returns {object|null} the new right-hand clip, or null if `sec` is not inside
 */
export function splitClip(project, clipId, sec) {
  const found = findClip(project, clipId);
  if (!found) return null;
  const { lane, clip } = found;
  const { at, end } = clipSpan(project, clip);
  const rate = clipRate(project, clip);
  const into = (sec - at) * rate;
  if (sec <= at || sec >= end || into < MIN_CLIP || clip.length - into < MIN_CLIP) return null;
  const right = { ...clip, id: newId('c'), offset: clip.offset + into, length: clip.length - into, start: secToBeat(project, sec), fadeIn: 0 };
  clip.length = into;
  clip.fadeOut = 0;
  lane.clips.splice(lane.clips.indexOf(clip) + 1, 0, right);
  return right;
}

/**
 * Copy clips to a clipboard object (plain data): positions relative to the
 * earliest clip, and the lane each one came from.
 */
export function copyClips(project, ids) {
  const found = ids.map((id) => findClip(project, id)).filter(Boolean);
  if (!found.length) return null;
  const first = Math.min(...found.map((f) => f.clip.start));
  const last = Math.max(...found.map((f) => clipBeats(project, f.clip).end));
  return {
    span: last - first,
    items: found.map(({ lane, clip }) => ({
      laneId: lane.id,
      laneIndex: project.lanes.indexOf(lane),
      laneName: lane.name,
      rel: clip.start - first,
      clip: JSON.parse(JSON.stringify(clip)),
    })),
  };
}

/**
 * Paste a clipboard at `beat`: each clip goes back to its lane (same id, else
 * same position in the lane order, else a new lane), with fresh ids.
 * @returns {string[]} ids of the pasted clips
 */
export function pasteClips(project, clipboard, beat) {
  if (!clipboard?.items.length) return [];
  const created = new Map(); // laneIndex → new lane, so a group stays together
  const ids = [];
  for (const item of clipboard.items) {
    let lane = project.lanes.find((l) => l.id === item.laneId) ?? project.lanes[item.laneIndex] ?? created.get(item.laneIndex);
    if (!lane) {
      lane = newLane(item.laneName);
      project.lanes.push(lane);
      created.set(item.laneIndex, lane);
    }
    const clip = { ...JSON.parse(JSON.stringify(item.clip)), id: newId('c'), start: Math.max(0, beat + item.rel) };
    lane.clips.push(clip);
    ids.push(clip.id);
  }
  return ids;
}

/** Duplicate clips right after the end of the group, in the same lanes. */
export function duplicateClips(project, ids) {
  const board = copyClips(project, ids);
  if (!board) return [];
  const first = Math.min(...board.items.map((i) => i.clip.start));
  return pasteClips(project, board, first + board.span);
}

/**
 * Repeat a clip end to end until `endBeat`; the last copy is shortened to
 * fit. The original keeps its place.
 * @returns {string[]} ids of the new copies
 */
export function loopClip(project, clipId, endBeat) {
  const found = findClip(project, clipId);
  if (!found) return [];
  const { lane, clip } = found;
  const { start, end } = clipBeats(project, clip);
  const step = end - start;
  if (step <= 0) return [];
  const rate = clipRate(project, clip);
  const ids = [];
  for (let at = end; at < endBeat - 1e-9; at += step) {
    const beats = Math.min(step, endBeat - at);
    const length = Math.min(clip.length, (beatToSec(project, beats) * rate));
    if (length < MIN_CLIP) break;
    const copy = { ...clip, id: newId('c'), start: at, length, fadeOut: beats < step ? 0 : clip.fadeOut };
    lane.clips.push(copy);
    ids.push(copy.id);
  }
  return ids;
}

/** Settings that must match for two clips to be joined into one. */
const JOIN_KEYS = ['songId', 'stem', 'follow', 'sourceBpm', 'semitones', 'formants', 'gain', 'pan'];

/**
 * Can `b` be joined to `a`? Same source and settings, and `b` plays exactly
 * what `a` would play at that moment if it went on (pieces of one clip after
 * a split, a trim or a duplicate in place).
 */
export function canJoin(project, a, b) {
  if (JOIN_KEYS.some((k) => a[k] !== b[k])) return false;
  const sourceGap = beatToSec(project, b.start - a.start) * clipRate(project, a);
  return Math.abs(b.offset - a.offset - sourceGap) < 1e-3;
}

/**
 * Join the selected clips that can be joined, lane by lane, in time order.
 * A gap between two pieces is filled back with the source audio.
 * @returns {{ kept: string[], removed: number }} ids of the joined clips, clips absorbed
 */
export function mergeClips(project, ids) {
  const wanted = new Set(ids);
  const kept = [];
  let removed = 0;
  for (const lane of project.lanes) {
    const picked = lane.clips.filter((c) => wanted.has(c.id)).sort((a, b) => a.start - b.start);
    const absorbed = new Set();
    for (let i = 0; i < picked.length; i++) {
      const a = picked[i];
      if (absorbed.has(a.id)) continue;
      let joined = false;
      for (let j = i + 1; j < picked.length; j++) {
        const b = picked[j];
        if (absorbed.has(b.id) || !canJoin(project, a, b)) continue;
        const end = Math.max(a.offset + a.length, b.offset + b.length);
        if (b.offset + b.length >= a.offset + a.length) a.fadeOut = b.fadeOut;
        a.length = end - a.offset;
        absorbed.add(b.id);
        joined = true;
      }
      if (joined) kept.push(a.id);
    }
    if (absorbed.size) {
      lane.clips = lane.clips.filter((c) => !absorbed.has(c.id));
      removed += absorbed.size;
    }
  }
  return { kept, removed };
}

/** Remove a clip; drop its lane if it became empty and has no name change. */
export function removeClip(project, clipId) {
  const found = findClip(project, clipId);
  if (!found) return;
  found.lane.clips = found.lane.clips.filter((c) => c.id !== clipId);
}

/** Copy of a project with fresh ids (project, lanes, clips), named "… (copie)". */
export function duplicateProject(project) {
  const copy = cloneProject(project);
  const now = Date.now();
  copy.id = newId('p');
  copy.name = `${project.name} (copie)`;
  copy.createdAt = now;
  copy.updatedAt = now;
  for (const lane of copy.lanes) {
    lane.id = newId('l');
    for (const c of lane.clips) c.id = newId('c');
  }
  return copy;
}

/** File name for an export: the project name without characters filesystems refuse. */
export function exportFileName(name, ext = 'wav') {
  const base = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return `${base || 'Mashup'}.${ext}`;
}

/** Sanity: plain JSON round trip (projects are stored as JSON-like objects). */
export const cloneProject = (p) => JSON.parse(JSON.stringify(p));

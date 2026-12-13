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

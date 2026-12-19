import { SAMPLE_RATE } from './config.js';
import { clipEnvelope, clipGainAt, clipFilterEnvelope } from './project.js';
import { limiterWorkletSource } from './limiter.js';

/**
 * Read a file, hash-ready bytes first (decodeAudioData detaches the buffer),
 * then decode and resample to 44.1 kHz.
 * @returns {Promise<{ audio: AudioBuffer, bytes: ArrayBuffer }>}
 */
export async function decodeFile(file) {
  const data = await file.arrayBuffer();
  const bytes = data.slice(0);
  // decodeAudioData on an OfflineAudioContext resamples to the context rate.
  const ctx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
  const audio = await ctx.decodeAudioData(data);
  return { audio, bytes };
}

/** Copy [startSec, startSec + durSec) of an AudioBuffer as two Float32Arrays. */
export function extract(buffer, startSec, durSec) {
  const start = Math.max(0, Math.min(buffer.length, Math.round(startSec * buffer.sampleRate)));
  const end = Math.min(buffer.length, start + Math.round(durSec * buffer.sampleRate));
  const left = buffer.getChannelData(0).slice(start, end);
  const right = (buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)).slice(start, end);
  return { left, right };
}

/** Stereo view of an AudioBuffer (a mono buffer gives the same array twice). */
export function channels(buffer) {
  const l = buffer.getChannelData(0);
  return [l, buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l];
}

/**
 * Multitrack player for the bottom bar. Lanes hold clips placed on a common
 * timeline; every clip is scheduled on the AudioContext clock, so lanes stay
 * sample-aligned. Graph: source → high-pass → low-pass → clip gain (fades,
 * automation) → panner → lane gain (volume, mute, solo) → bus → limiter (if
 * on) → master. Emits 'change' on load, state or seek.
 *
 * lane = { id, label, color, volume?, muted?, solo?, clips?, buffer? }
 * clip = { buffer, at = 0, offset = 0, length?, gain = 1, pan = 0, fadeIn = 0, fadeOut = 0,
 *          fadeInShape?, fadeOutShape?, auto? = { gain, hp, lp } (see project.js) }
 * A lane with `buffer` and no `clips` is one clip covering the whole buffer.
 */
export class Player extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.master = null;
    this.tracks = []; // lanes: { ..., gain, clips: [{ ..., nodes }] }
    this.meta = null;
    this.offset = 0; // timeline seconds when paused
    this.startedAt = 0; // ctx time matching timeline 0 while playing
    this.isPlaying = false;
    this.endMarker = null;
    this._volume = 0.9;
    this.limiterOn = false;
    this.limiterNode = null;
    this._limiterLoad = null;
    /** Lowest limiter gain over the last ~100 ms (1 = no reduction). */
    this.limiterGain = 1;
  }

  _ensureCtx() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.master = this.ctx.createGain();
      this.master.gain.value = this._volume;
      this.master.connect(this.ctx.destination);
      this.bus = this.ctx.createGain();
      this.bus.connect(this.master);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  /** Switch the limiter of the final mix (loads its AudioWorklet once). */
  setLimiter(on) {
    this._ensureCtx();
    this.limiterOn = on;
    if (on && !this.limiterNode) {
      this._limiterLoad ??= (async () => {
        const url = URL.createObjectURL(new Blob([limiterWorkletSource()], { type: 'text/javascript' }));
        try {
          await this.ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        const node = new AudioWorkletNode(this.ctx, 'chimere-limiter', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
        });
        node.port.onmessage = (e) => {
          if (this.limiterOn) this.limiterGain = e.data;
        };
        this.limiterNode = node;
        this._route();
      })().catch(() => {
        this._limiterLoad = null; // no limiter: playback goes on unlimited
      });
    }
    this._route();
  }

  _route() {
    this.bus.disconnect();
    this.limiterNode?.disconnect();
    if (this.limiterOn && this.limiterNode) {
      this.bus.connect(this.limiterNode);
      this.limiterNode.connect(this.master);
    } else {
      this.bus.connect(this.master);
      this.limiterGain = 1;
    }
  }

  /** AudioBuffer from two Float32Arrays (copied). */
  makeBuffer(left, right) {
    const buf = this._ensureCtx().createBuffer(2, left.length, SAMPLE_RATE);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    return buf;
  }

  get playing() {
    return this.isPlaying;
  }

  get duration() {
    let end = 0;
    for (const t of this.tracks) for (const c of t.clips) end = Math.max(end, c.at + c.length);
    return end;
  }

  get position() {
    if (!this.isPlaying) return this.offset;
    return Math.min(this.duration, Math.max(0, this.ctx.currentTime - this.startedAt));
  }

  get volume() {
    return this._volume;
  }

  set volume(v) {
    this._volume = v;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /**
   * Replace all lanes. keepPosition keeps the playhead (A/B between versions,
   * or live edits of a mashup); the play state is kept either way.
   */
  load(lanes, meta, { keepPosition = false, limiter = false } = {}) {
    const ctx = this._ensureCtx();
    if (limiter !== this.limiterOn) this.setLimiter(limiter);
    const wasPlaying = this.isPlaying;
    const pos = keepPosition ? this.position : 0;
    this._stopSources();
    for (const t of this.tracks) t.gain.disconnect();
    this.tracks = lanes.map((lane) => {
      const gain = ctx.createGain();
      gain.connect(this.bus);
      return { ...normalizeLane(lane), gain };
    });
    this.meta = meta;
    this._applyGains(true);
    this.offset = Math.min(pos, this.duration);
    if (wasPlaying) this._startSources();
    this._emit();
  }

  track(id) {
    return this.tracks.find((t) => t.id === id);
  }

  setTrack(id, changes) {
    const t = this.track(id);
    if (!t) return;
    Object.assign(t, changes);
    this._applyGains();
    this._emit();
  }

  /** A lane is heard if it is soloed, or if nothing is soloed and it isn't muted. */
  audible(t) {
    const anySolo = this.tracks.some((x) => x.solo);
    return anySolo ? t.solo : !t.muted;
  }

  _applyGains(immediate = false) {
    for (const t of this.tracks) {
      const g = this.audible(t) ? t.volume : 0;
      if (immediate) t.gain.gain.value = g;
      else t.gain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.01);
    }
  }

  play() {
    if (!this.tracks.length || this.isPlaying) return;
    this._ensureCtx();
    if (this.offset >= this.duration) this.offset = 0;
    this._startSources();
    this._emit();
  }

  pause() {
    if (!this.isPlaying) return;
    this.offset = this.position;
    this._stopSources();
    this._emit();
  }

  toggle() {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  seek(sec) {
    if (!this.tracks.length) return;
    const wasPlaying = this.isPlaying;
    this._stopSources();
    this.offset = Math.min(Math.max(0, sec), this.duration);
    if (wasPlaying) this._startSources();
    this._emit();
  }

  /** Stop and forget the lanes (frees the audio memory). */
  unload() {
    this._stopSources();
    for (const t of this.tracks) t.gain.disconnect();
    this.tracks = [];
    this.meta = null;
    this.offset = 0;
    this._emit();
  }

  _startSources() {
    const ctx = this.ctx;
    const when = ctx.currentTime + 0.03;
    const pos = this.offset;
    this.startedAt = when - pos;
    for (const t of this.tracks) {
      for (const c of t.clips) c.nodes = scheduleClip(ctx, t.gain, c, pos, when);
    }
    // End of the timeline, detected on the audio clock.
    const marker = ctx.createConstantSource();
    marker.offset.value = 0;
    marker.connect(this.master);
    marker.start(when);
    marker.stop(when + Math.max(0, this.duration - pos));
    marker.onended = () => {
      if (this.endMarker !== marker) return;
      this._stopSources();
      this.offset = 0;
      this._emit();
    };
    this.endMarker = marker;
    this.isPlaying = true;
  }

  _stopSources() {
    for (const t of this.tracks) {
      for (const c of t.clips) {
        if (!c.nodes) continue;
        const { src, nodes } = c.nodes;
        c.nodes = null;
        try {
          src.stop();
        } catch {
          // not started yet
        }
        for (const n of nodes) n.disconnect();
      }
    }
    if (this.endMarker) {
      const m = this.endMarker;
      this.endMarker = null;
      m.onended = null;
      try {
        m.stop();
      } catch {
        // already stopped
      }
      m.disconnect();
    }
    this.isPlaying = false;
  }

  _emit() {
    this.dispatchEvent(new Event('change'));
  }
}

/**
 * Program a clip's gain (level, fades, volume automation) on an AudioParam,
 * for a playback that starts `into` seconds into the clip at context time `startAt`.
 */
export function scheduleEnvelope(param, clip, into, startAt) {
  const pts = clipEnvelope(clip);
  param.setValueAtTime(clipGainAt(clip, into), startAt);
  for (const [t, g] of pts) {
    if (t <= into) continue;
    param.linearRampToValueAtTime(g, startAt + (t - into));
  }
}

/** Program a filter cutoff (exponential ramps between breakpoints). */
function scheduleFilter(param, pts, into, startAt) {
  let i = pts.findIndex((p) => p[0] > into);
  if (i < 0) i = pts.length;
  // Cutoff at `into`: interpolated on a log scale between its neighbours.
  const a = pts[Math.max(0, i - 1)];
  const b = pts[Math.min(pts.length - 1, i)];
  const k = b[0] > a[0] ? (into - a[0]) / (b[0] - a[0]) : 0;
  param.setValueAtTime(a[1] * (b[1] / a[1]) ** Math.min(1, Math.max(0, k)), startAt);
  for (; i < pts.length; i++) param.exponentialRampToValueAtTime(pts[i][1], startAt + (pts[i][0] - into));
}

/** Fill a lane's defaults; a lane with `buffer` and no `clips` gets one full clip. */
function normalizeLane(lane) {
  const clips = (lane.clips ?? [{ buffer: lane.buffer }]).map((c) => {
    const offset = c.offset ?? 0;
    return {
      at: 0,
      gain: 1,
      pan: 0,
      fadeIn: 0,
      fadeOut: 0,
      ...c,
      offset,
      length: Math.min(c.length ?? Infinity, c.buffer.duration - offset),
      nodes: null,
    };
  });
  return { volume: 1, muted: false, solo: false, ...lane, clips };
}

/**
 * Schedule one clip (source → filters → gain with fades → panner → `dest`)
 * for a playback of the timeline from `pos` seconds, starting at context time `when`.
 * @returns {{ src, nodes } | null} the nodes, or null if the clip is already over
 */
function scheduleClip(ctx, dest, c, pos, when) {
  if (c.at + c.length <= pos) return null;
  const into = Math.max(0, pos - c.at); // seconds already played of this clip
  const startAt = when + Math.max(0, c.at - pos);
  const src = ctx.createBufferSource();
  src.buffer = c.buffer;
  const nodes = [src];
  for (const kind of ['hp', 'lp']) {
    const pts = clipFilterEnvelope(c, kind);
    if (!pts) continue;
    const f = ctx.createBiquadFilter();
    f.type = kind === 'hp' ? 'highpass' : 'lowpass';
    f.Q.value = 20 * Math.log10(Math.SQRT1_2); // in dB for these types: Butterworth, no resonance bump
    scheduleFilter(f.frequency, pts, into, startAt);
    nodes.at(-1).connect(f);
    nodes.push(f);
  }
  const g = ctx.createGain();
  scheduleEnvelope(g.gain, c, into, startAt);
  nodes.at(-1).connect(g);
  nodes.push(g);
  if (c.pan) {
    const p = ctx.createStereoPanner();
    p.pan.value = c.pan;
    g.connect(p);
    nodes.push(p);
  }
  nodes.at(-1).connect(dest);
  src.start(startAt, c.offset + into, c.length - into);
  return { src, nodes };
}

/**
 * Render lanes (same format and graph as Player.load) to one stereo buffer,
 * in an OfflineAudioContext: off the main thread, faster than real time.
 * Mute and solo apply as in the player; the master volume and the limiter
 * do not (the export runs the same limiter in the encoder worker).
 * @returns {Promise<AudioBuffer>}
 */
export async function renderMix(lanes) {
  const norm = lanes.map(normalizeLane);
  let end = 0;
  for (const l of norm) for (const c of l.clips) end = Math.max(end, c.at + c.length);
  const length = Math.max(1, Math.ceil(end * SAMPLE_RATE));
  const ctx = new OfflineAudioContext(2, length, SAMPLE_RATE);
  const anySolo = norm.some((l) => l.solo);
  for (const lane of norm) {
    if (anySolo ? !lane.solo : lane.muted) continue;
    const gain = ctx.createGain();
    gain.gain.value = lane.volume;
    gain.connect(ctx.destination);
    for (const c of lane.clips) scheduleClip(ctx, gain, c, 0, 0);
  }
  return ctx.startRendering();
}

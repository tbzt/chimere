// Look-ahead peak limiter for the final mix. Pure DSP, unit-tested under Node.
// The same class runs in an AudioWorklet for playback (its source is shipped
// as a Blob module, so it must not reference anything outside itself) and in
// the encoder worker for the export: both give the same samples.
//
// Gain: for each input sample, the gain that keeps it under the ceiling; a
// minimum over the look-ahead window, a release towards 1, then a moving
// average over the same window. The output is delayed by window − 1 samples,
// so the averaged gain is already down when a peak comes out: no sample
// exceeds the ceiling, and the gain never jumps (no click).

/** −1 dBFS. */
export const LIMITER_CEILING = 10 ** (-1 / 20);

export const Limiter = class {
  /**
   * @param {number} sampleRate
   * @param {{ ceiling?: number, lookaheadMs?: number, releaseMs?: number }} [opts]
   */
  constructor(sampleRate, { ceiling = 10 ** (-1 / 20), lookaheadMs = 5, releaseMs = 150 } = {}) {
    const n = Math.max(1, Math.round((lookaheadMs * sampleRate) / 1000));
    this.n = n;
    this.ceiling = ceiling;
    this.alpha = 1 - Math.exp(-1 / ((releaseMs / 1000) * sampleRate));
    /** Delay of the output, in samples. */
    this.latency = n - 1;
    this.dl = new Float32Array(n); // last n input samples (ring)
    this.dr = new Float32Array(n);
    this.cap = n + 1; // monotonic deque for the sliding minimum
    this.qv = new Float64Array(this.cap);
    this.qi = new Float64Array(this.cap);
    this.qh = 0;
    this.qt = 0;
    this.rel = 1; // gain after release
    this.avg = new Float64Array(n).fill(1); // last n released gains (ring)
    this.sum = n;
    this.i = 0;
    /** Lowest gain applied since the last call to takeMinGain(). */
    this.minGain = 1;
  }

  /** Limit a block in place (left and right of the same length). */
  process(left, right) {
    const { n, cap, qv, qi, dl, dr, avg, ceiling, alpha } = this;
    let { qh, qt, rel, sum, i, minGain } = this;
    for (let k = 0; k < left.length; k++, i++) {
      const l = left[k];
      const r = right[k];
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const need = peak > ceiling ? ceiling / peak : 1;
      // Sliding minimum of `need` over the last n samples.
      while (qt > qh && qv[(qt - 1) % cap] >= need) qt--;
      qv[qt % cap] = need;
      qi[qt % cap] = i;
      qt++;
      while (qi[qh % cap] <= i - n) qh++;
      const held = qv[qh % cap];
      rel = held < rel ? held : rel + (held - rel) * alpha;
      const slot = i % n;
      sum += rel - avg[slot];
      avg[slot] = rel;
      const g = Math.min(1, sum / n);
      if (g < minGain) minGain = g;
      dl[slot] = l;
      dr[slot] = r;
      const out = (i + 1) % n; // sample from n − 1 samples ago
      left[k] = dl[out] * g;
      right[k] = dr[out] * g;
    }
    Object.assign(this, { qh, qt, rel, sum, i, minGain });
  }

  /** Lowest gain since the previous call (for a gain reduction meter). */
  takeMinGain() {
    const g = this.minGain;
    this.minGain = 1;
    return g;
  }
};

/**
 * Limit a whole stereo signal, latency compensated (same length, aligned).
 * @returns {[Float32Array, Float32Array]}
 */
export function limitSignal(left, right, sampleRate, opts) {
  const lim = new Limiter(sampleRate, opts);
  const d = lim.latency;
  const l = new Float32Array(left.length + d);
  const r = new Float32Array(right.length + d);
  l.set(left);
  r.set(right);
  lim.process(l, r);
  return [l.subarray(d), r.subarray(d)];
}

/** Source of the AudioWorklet module (playback): posts the lowest gain about 10 times a second. */
export function limiterWorkletSource() {
  return `const Limiter = (${Limiter.toString()});
class ChimereLimiter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.lim = new Limiter(sampleRate, options.processorOptions || {});
    this.count = 0;
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const inp = inputs[0];
    const n = out[0].length;
    if (inp && inp.length) {
      out[0].set(inp[0]);
      out[1].set(inp[1] || inp[0]);
    }
    this.lim.process(out[0], out[1]);
    this.count += n;
    if (this.count >= sampleRate / 10) {
      this.count = 0;
      this.port.postMessage(this.lim.takeMinGain());
    }
    return true;
  }
}
registerProcessor('chimere-limiter', ChimereLimiter);
`;
}

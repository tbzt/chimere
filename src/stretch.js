// Tempo and pitch changes, pre-rendered offline (Signalsmith Stretch, MIT).
// The library ships as an AudioWorklet; an OfflineAudioContext renders it
// as fast as possible on the audio rendering thread, off the main thread.
import SignalsmithStretch from 'signalsmith-stretch';
import { SAMPLE_RATE } from './config.js';

/**
 * Analysis window settings, compared by ear. Shorter blocks smear less in
 * time (less echo on voices, sharper drums); denser intervals (more overlap)
 * reduce the metallic "phasey" sound; longer blocks keep tonal music steadier.
 */
export const STRETCH_PRESETS = {
  default: { label: 'Standard (120 ms)', blockMs: 120, intervalMs: 30 },
  dense: { label: 'Dense (120 ms, plus de recouvrement)', blockMs: 120, intervalMs: 15 },
  voice: { label: 'Voix (70 ms)', blockMs: 70, intervalMs: 12 },
  short: { label: 'Court (45 ms)', blockMs: 45, intervalMs: 8 },
  tonal: { label: 'Tonal (180 ms)', blockMs: 180, intervalMs: 30 },
};
export const DEFAULT_PRESET = 'default';

/**
 * @param {AudioBuffer} buffer source
 * @param {object} opts
 * @param {number} [opts.rate] > 1 = faster
 * @param {number} [opts.semitones] transposition
 * @param {boolean} [opts.formants] keep the formants (timbre) when transposing
 * @param {string} [opts.preset] key of STRETCH_PRESETS
 * @returns {Promise<AudioBuffer>} rendered, length ≈ buffer.length / rate
 */
export async function renderStretched(buffer, { rate = 1, semitones = 0, formants = false, preset = DEFAULT_PRESET } = {}) {
  const outLength = Math.ceil(buffer.length / rate);
  const ctx = new OfflineAudioContext(2, outLength, SAMPLE_RATE);
  const node = await SignalsmithStretch(ctx);
  node.connect(ctx.destination);
  const { blockMs, intervalMs } = STRETCH_PRESETS[preset] ?? STRETCH_PRESETS[DEFAULT_PRESET];
  await node.configure({ blockMs, intervalMs });
  const l = buffer.getChannelData(0);
  const r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
  await node.addBuffers([l.slice(), r.slice()]);
  node.schedule({
    output: 0,
    active: true,
    input: 0,
    rate,
    semitones,
    formantCompensation: formants && semitones !== 0,
  });
  return ctx.startRendering();
}

// Encoding worker: float ↔ int16 conversions and WAV files, off the main thread.
// Request: { id, type, ... } — reply: { id, result } or { id, error }.
import { toInt16Interleaved, fromInt16Interleaved, encodeWav, mix, fitToCeiling } from './wav.js';
import { limitSignal } from './limiter.js';

self.addEventListener('message', ({ data: msg }) => {
  try {
    if (msg.type === 'int16') {
      // { tracks: { name: [l, r] } } → { name: Int16Array }
      const result = {};
      const transfer = [];
      for (const [name, [l, r]] of Object.entries(msg.tracks)) {
        result[name] = toInt16Interleaved(l, r);
        transfer.push(result[name].buffer);
      }
      self.postMessage({ id: msg.id, result }, transfer);
    } else if (msg.type === 'float') {
      // { tracks: { name: Int16Array } } → { name: [l, r] }
      const result = {};
      const transfer = [];
      for (const [name, pcm] of Object.entries(msg.tracks)) {
        result[name] = fromInt16Interleaved(pcm);
        transfer.push(result[name][0].buffer, result[name][1].buffer);
      }
      self.postMessage({ id: msg.id, result }, transfer);
    } else if (msg.type === 'wav') {
      // { signals: [[l, r], …], sampleRate } → WAV ArrayBuffer of their sum
      const [l, r] = msg.signals.length === 1 ? msg.signals[0] : mix(msg.signals);
      const wav = encodeWav(toInt16Interleaved(l, r), msg.sampleRate);
      self.postMessage({ id: msg.id, result: wav }, [wav]);
    } else if (msg.type === 'int16fit') {
      // { signal: [l, r], ceiling } → { pcm, gain }: interleaved int16 for the
      // library, turned down by `gain` if it peaks above the ceiling.
      const [l, r] = msg.signal;
      const { gain } = fitToCeiling(l, r, msg.ceiling ?? 1);
      const pcm = toInt16Interleaved(l, r);
      self.postMessage({ id: msg.id, result: { pcm, gain } }, [pcm.buffer]);
    } else if (msg.type === 'mixwav') {
      // { signal: [l, r], sampleRate, ceiling, limit } → { wav, peak, gain }:
      // the limiter of the playback when `limit` is set, then a mix whose peak
      // still exceeds the ceiling is turned down instead of clipping.
      let [l, r] = msg.signal;
      if (msg.limit) [l, r] = limitSignal(l, r, msg.sampleRate);
      const { peak, gain } = fitToCeiling(l, r, msg.ceiling ?? 1);
      const wav = encodeWav(toInt16Interleaved(l, r), msg.sampleRate);
      self.postMessage({ id: msg.id, result: { wav, peak, gain } }, [wav]);
    } else {
      throw new Error(`type inconnu : ${msg.type}`);
    }
  } catch (e) {
    self.postMessage({ id: msg.id, error: e?.message || String(e) });
  }
});

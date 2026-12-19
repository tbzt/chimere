# CLAUDE.md — Chimère (`chimere`)

Static web app (GitHub Pages) that splits songs into stems (vocals, drums, bass, other)
and, later, mixes stems from several songs into bootlegs. Everything runs in the browser.
The spec is `docs/fiche-projet.md` (French); read it before any feature work.

## Hard constraints

- Vanilla JavaScript, ES modules, Vite. No UI framework, no TypeScript build step.
- No server. Audio files and stems never leave the user's machine.
- No third-party trackers, analytics, CDN scripts or remote fonts. The only remote fetch
  allowed is the model from Hugging Face, pinned to a commit hash (see `src/config.js`).
- Heavy work (inference, time-stretch, encoding) runs off the main thread: Web Workers, or an
  OfflineAudioContext for the AudioWorklet-only time-stretch.
- Audio timing uses the `AudioContext` clock only, never `setTimeout`/`setInterval`.
- Never commit copyrighted audio. Test files go in `samples/` (git-ignored); demo audio
  must be Creative Commons.
- Any new dependency: check its license is AGPL-3.0 compatible and note it in
  the technical table of `docs/fiche-projet.md`.

## Model facts (HTDemucs, `timcsy/demucs-web-onnx`)

- File `htdemucs_embedded.onnx`, 181 MB, fp32, pinned in `src/config.js`.
- Inputs: `input` float32 `[1, 2, 343980]` (44.1 kHz stereo, 7.8 s) and `x` float32
  `[1, 4, 2048, 336]` (STFT real/imag per channel). Outputs: time branch `[1, 4, 2, 343980]`
  and frequency branch `[1, 4, 4, 2048, 336]`; stem order **drums, bass, other, vocals**.
- STFT / iSTFT are done in JS by the `demucs-web` package (`prepareModelInput`,
  `standaloneMask`, `standaloneIspec`); stem = time branch + iSTFT(freq branch).
- Longer audio = overlap-add in `src/separate.js`, a port of Demucs `apply_model` (25 % overlap,
  triangular window, offsets `range(0, length, stride)`, short last chunk centred on real audio).
  Checked 25 nov. 2026 against native Demucs 4.1 (`htdemucs`, shifts=0) on a 30 s excerpt:
  ≥ 58 dB SDR on every stem, so remaining artefacts are the model's, not the pipeline's.
- Cached in the Cache API under `chimere-model-v1`; bump the cache name when changing the model.
- `StemSplitio/htdemucs-onnx` (waveform-only graph) fails in onnxruntime-web 1.31 with
  `std::bad_alloc` (fp16 and fp32). Don't switch back without re-testing.

## Known runtime pitfalls

- Create workers inline as `new Worker(new URL('./x.js', import.meta.url), …)`: Vite only bundles
  them in that exact form (passing the URL through a variable works in dev, breaks the build).

- Multithreaded WASM hangs at session creation when ORT runs inside a Worker (Chromium 156,
  also with `ort.env.wasm.proxy`). The worker uses 1 thread by default; `?threads=N` opts in,
  with a 45 s watchdog in `main.js` that restarts in 1 thread. On the main thread 8 threads are
  ~2x faster but freeze the UI, so don't move inference there.
- WebGPU can silently return all-zero stems (no error) on a misconfigured browser: seen with
  Chrome launched with `--use-angle=vulkan --ozone-platform=wayland` (GTX 1060, Ubuntu). A clean
  Chrome matches WASM within 1 %. Every chunk goes through `checkChunk` (stems must add up to
  the input); on WebGPU a failure re-runs the whole separation in WASM. Réglages → *Diagnostic
  WebGPU* compares both backends and logs device limits and uncaptured WebGPU errors. The graph's
  normalisation prologue (`CPU_NODES`) is pinned to CPU as `monteslu/htdemucs-web-onnx` advises;
  not proven necessary here (`?cpunodes=0` disables it).
- Vite resolves `onnxruntime-web` with the `onnxruntime-web-use-extern-wasm` condition so the
  Emscripten glue `.mjs` stays a separate file (see `vite.config.js`).

## Layout

- `index.html`, `src/main.js`, `src/style.css` — UI shell (sidebar, views, bottom player; main thread)
- `src/router.js` — hash router (`#/bibliotheque`, `#/separer`, `#/mashups`, `#/reglages`)
- `src/worker.js` — model download/cache, ONNX session, per-chunk STFT + inference + iSTFT
- `src/separate.js` — pure chunking / overlap-add logic (no DOM, no ORT)
- `src/audio.js` — decoding, resampling, `Player`: lanes of clips on one timeline, every clip
  scheduled on the AudioContext clock (source → high-pass → low-pass → clip gain with fades and volume
  automation → panner → lane gain → bus → limiter AudioWorklet when on → master);
  the end of the timeline is a ConstantSource stopped on the audio clock. The song view is the
  special case of one full-length clip per lane. `renderMix` renders the same lane format and graph
  in an OfflineAudioContext (mix export; mute/solo apply, master volume and limiter do not: the export
  runs the limiter in the encoder worker)
- `src/limiter.js` — pure look-ahead limiter (−1 dBFS, 5 ms, latency n − 1 samples). Its class source is
  shipped to an AudioWorklet as a Blob, so it must stay self-contained (no outside references)
- `src/stretch.js` — time-stretch / pitch-shift with `signalsmith-stretch` (MIT). It only ships
  as an AudioWorklet, so clips are pre-rendered in an OfflineAudioContext (audio rendering thread,
  ≈ 30× real time). Not Rubber Band: the npm builds are GPL-2.0-only or ambiguous, not AGPL-safe.
  `STRETCH_PRESETS` (block / interval sizes, per project `stretchPreset`) and formant compensation
  (per clip `formants`) were compared by ear on vocals: no clear difference, *Standard* (120 ms) stays
  the default. Remaining vocal artefacts are mostly Demucs bleed, not the stretch
- `src/project.js` — pure mashup model (lanes, clips placed in beats, source part in seconds,
  snapping, fades; `clipRate` = project tempo / source tempo, picking ×1, ×2 or ×½; edits `trimClip`,
  `splitClip`, `copyClips` / `pasteClips`, `duplicateClips`, `loopClip`, `moveClips`, `mergeClips`; fade
  shapes; automation `clip.auto = { gain, hp, lp }` as [source second, 0…1] points, converted to clip time by
  `clipAutomation`; new clip fields need defaults in `newClip` and `normalizeProject`); `src/mashup.js` — Mashups view (sources, timeline, inspector, autosave, project
  list, WAV export of the mix through the encoder worker's `mixwav` job, turned down if it peaks above 0.98)
- `src/history.js` — pure undo/redo of snapshot strings (`History`: commit with a merge key for repeated
  gestures, undo, redo, rebase). `mashup.js` commits `JSON` of the project in `changed()`; pass
  `record: false` for changes that are not user edits (tempo resync from the library)
- `src/wav.js` — pure PCM helpers (int16, WAV, mix, peaks); `src/encoder.worker.js` runs them
- `src/analysis.js` — pure tempo (onset flux + comb autocorrelation, on drums) and key (chroma +
  Krumhansl profiles, on bass + other) estimation, Camelot codes; run by `src/analysis.worker.js`.
  Results live in `meta.analysis` ({ auto, bpm, tonic, mode }; manual edits keep `auto`)
- `src/library.js` — IndexedDB library (idb-keyval): `meta:<id>` + `pcm:<id>:<track>` int16;
  id = SHA-256 of the file bytes + model revision; `project:<id>` for mashups. Frozen mashup audio is a
  library entry with `kind: 'frozen'`, a single track `original` and the project tempo/key as analysis
  (`tonic` may be null); the song view can't open it, the library exports it as WAV
- `src/config.js` — model URL, constants
- `src/sw.js` — the only service worker (one per scope): adds COOP/COEP on GitHub Pages and serves the
  app from `chimere-app-<version>` (never touches `chimere-model-v1`). Not bundled: the `serviceWorker`
  plugin in `vite.config.js` fills in `const BUILD = self.__BUILD__;` with the build's files and emits
  `dist/sw.js`, and adds `public/sw-register.js` to the page (production only; dev has the headers).
  Updates wait for the user (*Recharger* in the sidebar, `src/pwa.js`)
- `public/manifest.webmanifest`, icons drawn by `npm run icons` (`scripts/make-icons.js`)
- `.github/workflows/deploy.yml` — build and deploy to Pages

## Commands

- `npm install`
- `npm run dev` — dev server with COOP/COEP headers set by Vite
- `npm run build` / `npm run preview`
- `npm test` — Node unit tests (`separate`, `router`, `wav`, `analysis`, `project`, `history`, `automation`)
- npm/node live in `~/.local/bin` (not on the default PATH of tool shells)

## Conventions

- UI text in French; code, identifiers and comments in English.
- Work by the plan steps in the spec; each step ships and is tested by ear before the next.
- Keep `separate.js` free of browser APIs so it can be unit-tested under Node.

// Mashup view: sources from the library, timeline with lanes and clips,
// clip inspector, autosave. Audio goes through the shared Player.
import { STEM_LABELS, SAMPLE_RATE } from './config.js';
import { renderMix } from './audio.js';
import { computePeaks } from './wav.js';
import { keyName, keyNameFr, camelot, camelotCompatible } from './analysis.js';
import { renderStretched, STRETCH_PRESETS } from './stretch.js';
import { History } from './history.js';
import { listSongs, getSong, loadTrack, saveSong, saveProject, loadProject, listProjects, deleteProject } from './library.js';
import {
  newProject,
  newLane,
  newClip,
  beatToSec,
  secToBeat,
  projectDuration,
  snapBeat,
  findClip,
  moveClips,
  removeClip,
  trimClip,
  splitClip,
  copyClips,
  pasteClips,
  duplicateClips,
  loopClip,
  clipBeats,
  mergeClips,
  newId,
  sourcesOf,
  clipSpan,
  clipRate,
  needsRender,
  renderKey,
  normalizeProject,
  clipTempoRatio,
  RATE_WARNING,
  duplicateProject,
  exportFileName,
  clipAutomation,
  addAutoPoint,
  moveAutoPoint,
  removeAutoPoint,
  autoValueAt,
  setFilter,
  filterFreq,
  filterOpen,
  emptyAuto,
  AUTO_DEFAULT,
  FADE_SHAPES,
} from './project.js';

const $ = (id) => document.getElementById(id);

export const SOURCE_STEMS = [
  { id: 'vocals', label: STEM_LABELS.vocals, color: '--stem-vocals' },
  { id: 'drums', label: STEM_LABELS.drums, color: '--stem-drums' },
  { id: 'bass', label: STEM_LABELS.bass, color: '--stem-bass' },
  { id: 'other', label: STEM_LABELS.other, color: '--stem-other' },
  { id: 'instrumental', label: 'Instrumental', color: '--accent' },
];
/** A frozen (bounced) audio has a single track, 'original'. */
const FROZEN_STEM = { id: 'original', label: 'Audio figé', color: '--text' };
const stemInfo = (id) => SOURCE_STEMS.find((s) => s.id === id) ?? (id === 'original' ? FROZEN_STEM : { label: id, color: '--muted' });
/** "C major · 8B" style key, or '' when the key is unknown. */
/** Clip label: "Voix · Song", or the frozen audio's own name. */
const clipName = (clip, meta) =>
  clip.stem === 'original' && meta ? meta.name : `${stemInfo(clip.stem).label} · ${meta?.name ?? 'source manquante'}`;
const keyText = (a) => (a?.tonic != null ? `${keyName(a.tonic, a.mode)} · ${camelot(a.tonic, a.mode)}` : '');
const HEAD_W = 170; // px, lane header column
/** "+6,1 %" style tempo change. */
const fmtRate = (rate) => `${rate > 1 ? '+' : '−'}${Math.abs((rate - 1) * 100).toFixed(1).replace('.', ',')} %`;
const PEAK_BUCKETS = 4000;
const CURRENT_KEY = 'chimere-current-project';
/** Export ceiling: a mix peaking above it is turned down (≈ −0,2 dBFS). */
const EXPORT_CEILING = 0.98;
/** Automation editing modes (A cycles through them). */
const EDIT_MODES = ['clips', 'gain', 'hp', 'lp'];
const AUTO_LABELS = { gain: 'Volume', hp: 'Passe-haut', lp: 'Passe-bas' };
const fmtDb = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(1).replace('.', ',').replace('-', '−') : '−∞');
const fmtHz = (hz) => (hz < 1000 ? `${Math.round(hz)} Hz` : `${(hz / 1000).toFixed(hz < 10000 ? 1 : 0).replace('.', ',')} kHz`);
/** "×0,50 (−6,0 dB)" for a volume point, "1,2 kHz" for a filter point. */
const autoText = (param, v) => (param === 'gain' ? `×${v.toFixed(2).replace('.', ',')} (${fmtDb(v)} dB)` : fmtHz(filterFreq(v)));
const fmtTime = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** Save a buffer as a file (download, nothing leaves the machine). */
function download(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // Give the download time to start before freeing the blob (not audio timing).
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * @param {object} deps
 * @param {import('./audio.js').Player} deps.player
 * @param {(type: string, payload: object, transfer?: Transferable[]) => Promise<any>} deps.encode
 * @param {(text: string) => void} deps.log
 * @param {() => void} [deps.onLibraryChange] called after a frozen audio is added to the library
 */
export function initMashup({ player, encode, log, onLibraryChange = () => {} }) {
  let project = null;
  let songs = new Map(); // songId → meta
  const sources = new Map(); // "songId:stem" → Promise<{ buffer, peaks }>
  const renders = new Map(); // renderKey → Promise<AudioBuffer> (stretched / transposed)
  const pending = new Set(); // renderKeys being computed
  const selection = new Set(); // selected clip ids
  let primary = null; // clip shown in the inspector (last clicked)
  const history = new History();
  let clipboard = null; // copied clips (plain data, kept across projects)
  let pxPerBeat = 12;
  let saveTimer = 0;
  let editMode = 'clips'; // or an automated parameter: 'gain', 'hp', 'lp'

  // --- Sources: library tracks decoded on demand, kept in memory ---
  function getSource(songId, stem) {
    const key = `${songId}:${stem}`;
    if (!sources.has(key)) {
      const p = (async () => {
        const names = stem === 'instrumental' ? ['drums', 'bass', 'other'] : [stem];
        const pcm = {};
        for (const n of names) pcm[n] = await loadTrack(songId, n);
        const floats = await encode('float', { tracks: pcm }, Object.values(pcm).map((a) => a.buffer));
        let [l, r] = floats[names[0]];
        if (names.length > 1) {
          l = l.slice();
          r = r.slice();
          for (const n of names.slice(1)) {
            const [nl, nr] = floats[n];
            for (let i = 0; i < l.length; i++) {
              l[i] += nl[i];
              r[i] += nr[i];
            }
          }
        }
        const buffer = player.makeBuffer(l, r);
        return { buffer, peaks: computePeaks(l, r, PEAK_BUCKETS) };
      })();
      p.catch(() => sources.delete(key));
      sources.set(key, p);
    }
    return sources.get(key);
  }

  // --- Stretched / transposed versions, pre-rendered and cached ---
  function getRendered(clip) {
    if (!needsRender(project, clip)) return getSource(clip.songId, clip.stem).then((s) => s.buffer);
    const key = renderKey(project, clip);
    if (!renders.has(key)) {
      const rate = clipRate(project, clip);
      const { semitones, formants } = clip;
      const preset = project.stretchPreset;
      pending.add(key);
      updateRenderStatus();
      const p = getSource(clip.songId, clip.stem)
        .then((s) => renderStretched(s.buffer, { rate, semitones, formants, preset }))
        .finally(() => {
          pending.delete(key);
          updateRenderStatus();
          renderClipsOnly();
        });
      p.catch((e) => {
        renders.delete(key);
        log(`Mashup : calage impossible (${e.message}).`);
      });
      renders.set(key, p);
    }
    return renders.get(key);
  }

  /** Start the renders the project needs, one after the other; drop unused ones. */
  let preparing = Promise.resolve();
  function prepareRenders() {
    // Keep the renders of every preset for the clips in use, so switching
    // presets back and forth (to compare by ear) doesn't recompute.
    const base = (key) => key.split('|')[0];
    const used = new Set();
    for (const lane of project.lanes) for (const c of lane.clips) if (needsRender(project, c)) used.add(base(renderKey(project, c)));
    for (const key of renders.keys()) if (!used.has(base(key)) && !pending.has(key)) renders.delete(key);
    preparing = preparing.then(async () => {
      for (const lane of project.lanes) {
        for (const c of lane.clips) {
          if (needsRender(project, c)) await getRendered(c).catch(() => {});
        }
      }
    });
    return preparing;
  }

  function updateRenderStatus() {
    const n = pending.size;
    $('mx-status').textContent = n ? `Calage du tempo et de la tonalité… (${n} clip${n > 1 ? 's' : ''})` : '';
  }

  // --- History (undo / redo of every edit, per project, in memory) ---
  /** The project as a string, without its modification date. */
  const snapshot = () => JSON.stringify(project, (k, v) => (k === 'updatedAt' ? undefined : v));

  function updateUndoButtons() {
    $('mx-undo').disabled = !history.canUndo;
    $('mx-redo').disabled = !history.canRedo;
  }

  function restoreState(state) {
    if (state === null) return;
    project = normalizeProject(JSON.parse(state));
    for (const id of [...selection]) if (!findClip(project, id)) selection.delete(id);
    if (player.meta?.kind === 'mashup' && player.meta.id === project.id) player.meta.title = project.name;
    render();
    changed({ record: false });
    updateUndoButtons();
  }
  const undo = () => restoreState(history.undo());
  const redo = () => restoreState(history.redo());
  $('mx-undo').addEventListener('click', undo);
  $('mx-redo').addEventListener('click', redo);

  // --- Persistence (debounced autosave; timers are UI only, not audio) ---
  /**
   * After every edit: undo step, autosave, audio refresh.
   * @param {object} [opts]
   * @param {boolean} [opts.audio] the edit changes the sound (re-render, reload the player)
   * @param {boolean} [opts.record] false for changes that are not user edits (no undo step)
   * @param {string} [opts.merge] edits with the same key in a row form one undo step
   */
  function changed({ audio = true, record = true, merge = null } = {}) {
    project.updatedAt = Date.now();
    if (record) history.commit(snapshot(), merge);
    else history.rebase(snapshot());
    updateUndoButtons();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      saveProject(project)
        .then(() => !$('mx-projects').hidden && renderProjects())
        .catch((e) => log(`Mashup : sauvegarde impossible (${e.message}).`));
    }, 400);
    if (audio) {
      prepareRenders();
      if (player.meta?.kind === 'mashup') loadIntoPlayer({ keepPosition: true });
    }
  }

  /** Write a pending autosave now (before switching projects). */
  async function flushSave() {
    if (!saveTimer || !project) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    await saveProject(project);
  }

  async function openProject(p) {
    if (player.meta?.kind === 'mashup' && player.meta.id !== p.id) player.unload();
    $('mx-export-status').textContent = '';
    project = normalizeProject(p);
    selection.clear();
    primary = null;
    history.reset(snapshot());
    updateUndoButtons();
    try {
      localStorage.setItem(CURRENT_KEY, p.id);
    } catch {
      // storage unavailable
    }
    render();
    // Decode the sources in the background so playback starts fast.
    for (const key of sourcesOf(project)) {
      const [songId, stem] = key.split(':');
      getSource(songId, stem).then(renderClipsOnly, () => {});
    }
    prepareRenders();
  }

  async function restore() {
    let id = null;
    try {
      id = localStorage.getItem(CURRENT_KEY);
    } catch {
      // storage unavailable
    }
    const p = id ? await loadProject(id).catch(() => null) : null;
    await openProject(p ?? newProject());
    await renderSources();
  }

  // --- Playback and export ---
  /** Lanes of rendered clips, in the Player format (also used by the export). */
  async function buildLanes() {
    const lanes = [];
    for (const lane of project.lanes) {
      const clips = (await Promise.all(lane.clips.map((c) => buildClip(c)))).filter(Boolean);
      lanes.push({ id: lane.id, label: lane.name, volume: lane.volume, muted: lane.muted, solo: lane.solo, clips });
    }
    return lanes;
  }

  /** A clip in the Player format (rendered buffer, seconds), or null if its source is missing. */
  async function buildClip(c, shiftSec = 0) {
    let buffer;
    try {
      buffer = await getRendered(c);
    } catch {
      return null;
    }
    const rate = clipRate(project, c);
    return {
      buffer,
      at: beatToSec(project, c.start) - shiftSec,
      offset: c.offset / rate,
      length: c.length / rate,
      gain: c.gain,
      pan: c.pan,
      fadeIn: c.fadeIn,
      fadeOut: c.fadeOut,
      fadeInShape: c.fadeInShape,
      fadeOutShape: c.fadeOutShape,
      auto: clipAutomation(project, c),
    };
  }

  async function loadIntoPlayer({ keepPosition = false } = {}) {
    const lanes = await buildLanes();
    player.load(
      lanes,
      { kind: 'mashup', id: project.id, title: project.name, sub: 'Mashup', color: '--accent' },
      { keepPosition, limiter: project.limiter },
    );
  }

  $('mx-play').addEventListener('click', async () => {
    if (player.meta?.kind === 'mashup' && player.meta.id === project.id) {
      player.toggle();
      return;
    }
    if (!project.lanes.some((l) => l.clips.length)) return;
    $('mx-play').disabled = true;
    if (pending.size) $('mx-play').textContent = 'Calage…';
    try {
      await loadIntoPlayer();
      player.play();
    } finally {
      $('mx-play').disabled = false;
    }
  });

  // Export: the whole mix rendered offline (same graph as playback: fades,
  // pan, lane volume, mute and solo), encoded as 16-bit WAV in the worker.
  $('mx-export').addEventListener('click', async () => {
    const status = $('mx-export-status');
    if (!project.lanes.some((l) => l.clips.length)) {
      status.textContent = 'Rien à exporter : ajoutez d\'abord des pistes.';
      return;
    }
    const p = project;
    $('mx-export').disabled = true;
    try {
      status.textContent = pending.size ? 'Export : calage des clips…' : 'Export : mixage…';
      await prepareRenders();
      status.textContent = 'Export : mixage…';
      const mixed = await renderMix(await buildLanes());
      status.textContent = 'Export : encodage…';
      const l = mixed.getChannelData(0).slice();
      const r = mixed.getChannelData(1).slice();
      const { wav, peak, gain } = await encode(
        'mixwav',
        { signal: [l, r], sampleRate: SAMPLE_RATE, ceiling: EXPORT_CEILING, limit: p.limiter },
        [l.buffer, r.buffer],
      );
      const name = exportFileName(p.name);
      download(wav, name, 'audio/wav');
      const db = (x) => (20 * Math.log10(x)).toFixed(1).replace('.', ',').replace('-', '−');
      status.textContent =
        `« ${name} » exporté (${fmtTime(mixed.duration)}, ${Math.round(wav.byteLength / 1e6)} Mo).` +
        (gain < 1 ? ` Le mix saturait (crête à +${db(peak)} dB) : il a été baissé de ${db(gain).replace('−', '')} dB.` : '');
    } catch (e) {
      status.textContent = `Échec de l'export : ${e.message}`;
    } finally {
      $('mx-export').disabled = false;
    }
  });

  // --- Project list ---
  async function renderProjects() {
    const ul = $('mx-project-list');
    let list = [];
    try {
      list = await listProjects();
    } catch (e) {
      log(`Mashup : liste des projets illisible (${e.message}).`);
    }
    // The current project may not be saved yet (new and still empty).
    if (project && !list.some((p) => p.id === project.id)) list.unshift(project);
    ul.innerHTML = '';
    for (const p of list) {
      const li = document.createElement('li');
      const current = p.id === project?.id;
      li.className = 'song-card';
      li.classList.toggle('current', current);
      li.innerHTML = `
        <div class="song-text">
          <strong class="song-name"></strong>
          <span class="muted small tabular song-sub"></span>
        </div>
        <button data-act="open"></button>
        <button data-act="duplicate">Dupliquer</button>
        <button data-act="delete">Supprimer</button>`;
      li.querySelector('.song-name').textContent = p.name;
      const clips = p.lanes.reduce((n, l) => n + l.clips.length, 0);
      li.querySelector('.song-sub').textContent = [
        `${p.bpm} BPM`,
        `${clips} clip${clips > 1 ? 's' : ''}`,
        `modifié le ${new Date(p.updatedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`,
      ].join(' · ');
      const open = li.querySelector('[data-act="open"]');
      open.textContent = current ? 'Ouvert' : 'Ouvrir';
      open.disabled = current;
      open.classList.toggle('primary', !current);
      open.addEventListener('click', async () => {
        await flushSave();
        const fresh = await loadProject(p.id);
        if (fresh) await openProject(fresh);
        renderProjects();
      });
      li.querySelector('[data-act="duplicate"]').addEventListener('click', async () => {
        await flushSave();
        const src = current ? project : await loadProject(p.id);
        const copy = duplicateProject(src);
        await saveProject(copy);
        await openProject(copy);
        renderProjects();
      });
      li.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        if (!confirm(`Supprimer le mashup « ${p.name} » ? Les morceaux de la bibliothèque sont conservés.`)) return;
        await deleteProject(p.id);
        if (current) {
          clearTimeout(saveTimer);
          saveTimer = 0;
          const rest = await listProjects();
          await openProject(rest[0] ?? newProject());
        }
        renderProjects();
      });
      ul.append(li);
    }
  }

  $('mx-projects-btn').addEventListener('click', () => {
    const panel = $('mx-projects');
    panel.hidden = !panel.hidden;
    $('mx-projects-btn').setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) renderProjects();
  });

  // --- Source list ---
  async function renderSources() {
    let list = [];
    try {
      list = await listSongs();
    } catch (e) {
      log(`Mashup : bibliothèque illisible (${e.message}).`);
    }
    songs = new Map(list.map((m) => [m.id, m]));
    // Follow tempo corrections made in the song view.
    let resynced = false;
    for (const lane of project?.lanes ?? []) {
      for (const c of lane.clips) {
        const bpm = songs.get(c.songId)?.analysis?.bpm ?? null;
        if (bpm && bpm !== c.sourceBpm) {
          c.sourceBpm = bpm;
          resynced = true;
        }
      }
    }
    if (resynced) {
      render();
      changed({ record: false });
    }
    const ul = $('mx-sources');
    ul.innerHTML = '';
    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'muted small';
      li.textContent = 'Séparez d\'abord un morceau : il apparaîtra ici.';
      ul.append(li);
    }
    for (const meta of list) {
      const li = document.createElement('li');
      li.className = 'source';
      const a = meta.analysis;
      li.innerHTML = '<strong class="source-name"></strong><span class="muted small tabular source-sub"></span><div class="source-stems"></div>';
      li.querySelector('.source-name').textContent = meta.name;
      li.querySelector('.source-sub').textContent =
        (meta.kind === 'frozen' ? 'audio figé · ' : '') + (a ? [`${a.bpm} BPM`, keyText(a)].filter(Boolean).join(' · ') : 'non analysé');
      for (const s of meta.kind === 'frozen' ? [FROZEN_STEM] : SOURCE_STEMS) {
        const chip = document.createElement('button');
        chip.className = 'stem-chip';
        chip.draggable = true;
        chip.textContent = s.label;
        chip.style.setProperty('--c', `var(${s.color})`);
        chip.title = `Ajouter « ${s.label} » de ${meta.name}`;
        chip.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('application/x-chimere-source', JSON.stringify({ songId: meta.id, stem: s.id }));
          e.dataTransfer.effectAllowed = 'copy';
        });
        chip.addEventListener('click', () => addClip(meta.id, s.id, null, secToBeat(project, playheadSec())));
        li.querySelector('.source-stems').append(chip);
      }
      ul.append(li);
    }
    renderClipsOnly();
  }

  function playheadSec() {
    return player.meta?.kind === 'mashup' && player.meta.id === project.id ? player.position : 0;
  }

  // --- Editing ---
  async function addClip(songId, stem, laneId, beat) {
    const meta = songs.get(songId) ?? (await getSong(songId));
    if (!meta) return;
    // The first clip sets the project tempo to its song's tempo.
    const first = !project.lanes.some((l) => l.clips.length);
    if (first && meta.analysis?.bpm) project.bpm = meta.analysis.bpm;
    if (first && meta.analysis) project.key = { tonic: meta.analysis.tonic, mode: meta.analysis.mode };
    let lane = project.lanes.find((l) => l.id === laneId);
    if (!lane) {
      lane = newLane(`${stemInfo(stem).label} · ${meta.name}`);
      project.lanes.push(lane);
    }
    const clip = newClip({
      songId,
      stem,
      start: snapBeat(beat, $('mx-snap').value, project.beatsPerBar),
      length: meta.duration,
      sourceBpm: meta.analysis?.bpm ?? null,
    });
    lane.clips.push(clip);
    selection.clear();
    selection.add(clip.id);
    primary = clip.id;
    render();
    changed();
    getSource(songId, stem).then(renderClipsOnly, (e) => log(`Mashup : piste illisible (${e.message}).`));
  }

  function deleteSelected() {
    if (!selection.size) return;
    for (const id of selection) removeClip(project, id);
    selection.clear();
    primary = null;
    render();
    changed();
  }

  const selectedClips = () => [...selection].map((id) => findClip(project, id)?.clip).filter(Boolean);
  const primaryClip = () => (selection.has(primary) && findClip(project, primary)?.clip) || selectedClips()[0] || null;

  /** Show the selection on the drawn clips (without rebuilding them). */
  function paintSelection() {
    document.querySelectorAll('#mx-timeline .clip').forEach((n) => n.classList.toggle('selected', selection.has(n.dataset.clip)));
  }

  function selectOnly(ids) {
    selection.clear();
    for (const id of ids) selection.add(id);
    if (!selection.has(primary)) primary = ids[0] ?? null;
    paintSelection();
    renderInspector();
  }

  // --- Rendering ---
  const totalBeats = () =>
    Math.max(64, Math.ceil((secToBeat(project, projectDuration(project)) + 32) / project.beatsPerBar) * project.beatsPerBar);

  function render() {
    $('mx-name').value = project.name;
    $('mx-key').value = project.key ? `${project.key.tonic}:${project.key.mode}` : '';
    $('mx-quality').value = project.stretchPreset;
    $('mx-limiter').checked = project.limiter;
    $('mx-mode').value = editMode;
    if (document.activeElement !== $('mx-bpm')) $('mx-bpm').value = String(project.bpm);
    const tl = $('mx-timeline');
    tl.classList.toggle('auto-mode', editMode !== 'clips');
    const width = totalBeats() * pxPerBeat;
    tl.style.setProperty('--head-w', `${HEAD_W}px`);
    tl.style.width = `${HEAD_W + width}px`;
    tl.innerHTML = '';

    // Ruler: bar numbers, click to seek.
    const ruler = document.createElement('div');
    ruler.className = 'tl-row tl-ruler';
    ruler.innerHTML = '<div class="tl-head muted small">Mesures</div><div class="tl-body"></div>';
    const rb = ruler.querySelector('.tl-body');
    const barPx = project.beatsPerBar * pxPerBeat;
    const every = barPx < 24 ? 8 : barPx < 48 ? 4 : 1;
    for (let bar = 0; bar * project.beatsPerBar < totalBeats(); bar += every) {
      const m = document.createElement('span');
      m.className = 'bar-num';
      m.style.left = `${bar * barPx}px`;
      m.textContent = String(bar + 1);
      rb.append(m);
    }
    rb.addEventListener('click', async (e) => {
      const beat = (e.clientX - rb.getBoundingClientRect().left) / pxPerBeat;
      if (player.meta?.kind !== 'mashup' || player.meta.id !== project.id) await loadIntoPlayer();
      player.seek(beatToSec(project, Math.max(0, beat)));
    });
    tl.append(ruler);

    for (const lane of project.lanes) tl.append(renderLane(lane));

    // Drop zone for a new lane.
    const add = document.createElement('div');
    add.className = 'tl-row tl-new';
    add.innerHTML = '<div class="tl-head muted small">Nouvelle ligne</div><div class="tl-body drop-hint">Déposez une piste ici pour créer une ligne</div>';
    wireDrop(add.querySelector('.tl-body'), null);
    tl.append(add);

    const ph = document.createElement('div');
    ph.className = 'tl-ph';
    ph.id = 'mx-ph';
    tl.append(ph);
    tl.style.setProperty('--beat-px', `${pxPerBeat}px`);
    tl.style.setProperty('--bar-px', `${barPx}px`);

    renderClipsOnly();
    renderInspector();
    renderPlayhead();
  }

  function renderLane(lane) {
    const row = document.createElement('div');
    row.className = 'tl-row tl-lane';
    row.dataset.lane = lane.id;
    row.innerHTML = `
      <div class="tl-head">
        <input class="lane-name" aria-label="Nom de la ligne" />
        <div class="lane-ctrl">
          <button class="tbtn" data-act="solo" aria-pressed="false" title="Solo">S</button>
          <button class="tbtn" data-act="mute" aria-pressed="false" title="Muet">M</button>
          <input class="tvol" type="range" min="0" max="1.5" step="0.01" aria-label="Volume de la ligne" />
          <button class="tbtn" data-act="freeze" title="Figer la ligne en un seul audio" aria-label="Figer la ligne">F</button>
          <button class="tbtn" data-act="remove" title="Supprimer la ligne" aria-label="Supprimer la ligne">×</button>
        </div>
      </div>
      <div class="tl-body"></div>`;
    const name = row.querySelector('.lane-name');
    name.value = lane.name;
    name.addEventListener('change', () => {
      lane.name = name.value.trim() || lane.name;
      changed({ audio: false });
    });
    row.querySelector('[data-act="solo"]').setAttribute('aria-pressed', String(lane.solo));
    row.querySelector('[data-act="mute"]').setAttribute('aria-pressed', String(lane.muted));
    const vol = row.querySelector('.tvol');
    vol.value = String(lane.volume);
    vol.addEventListener('input', () => {
      lane.volume = Number(vol.value);
      player.setTrack(lane.id, { volume: lane.volume });
      changed({ audio: false, merge: `volume:${lane.id}` });
    });
    row.querySelector('.lane-ctrl').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'solo' || act === 'mute') {
        const key = act === 'solo' ? 'solo' : 'muted';
        lane[key] = !lane[key];
        e.target.setAttribute('aria-pressed', String(lane[key]));
        player.setTrack(lane.id, { [key]: lane[key] });
        changed({ audio: false });
        renderClipsOnly();
      } else if (act === 'freeze') {
        if (lane.clips.length) freezeClips(lane.clips.map((c) => c.id));
      } else if (act === 'remove') {
        if (lane.clips.length && !confirm(`Supprimer la ligne « ${lane.name} » et ses ${lane.clips.length} clip(s) ?`)) return;
        project.lanes = project.lanes.filter((l) => l !== lane);
        render();
        changed();
      }
    });
    wireDrop(row.querySelector('.tl-body'), lane.id);
    wireMarquee(row.querySelector('.tl-body'));
    return row;
  }

  function wireDrop(body, laneId) {
    body.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('application/x-chimere-source')) return;
      e.preventDefault();
      body.classList.add('over');
    });
    body.addEventListener('dragleave', () => body.classList.remove('over'));
    body.addEventListener('drop', (e) => {
      body.classList.remove('over');
      const data = e.dataTransfer.getData('application/x-chimere-source');
      if (!data) return;
      e.preventDefault();
      const { songId, stem } = JSON.parse(data);
      const beat = (e.clientX - body.getBoundingClientRect().left) / pxPerBeat;
      addClip(songId, stem, laneId, e.altKey ? Math.max(0, beat) : beat);
    });
  }

  // Rectangle selection: drag on an empty part of a lane. Shift adds to the
  // selection; a click on an empty part clears it.
  function wireMarquee(body) {
    body.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target !== body) return;
      e.preventDefault();
      document.activeElement?.blur?.();
      try {
        body.setPointerCapture(e.pointerId);
      } catch {
        // synthetic pointer
      }
      const tl = $('mx-timeline');
      const base = e.shiftKey ? new Set(selection) : new Set();
      const x0 = e.clientX;
      const y0 = e.clientY;
      let box = null;
      const onMove = (ev) => {
        if (!box && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
        if (!box) {
          box = document.createElement('div');
          box.className = 'marquee';
          tl.append(box);
        }
        const r = tl.getBoundingClientRect();
        const left = Math.min(x0, ev.clientX);
        const right = Math.max(x0, ev.clientX);
        const top = Math.min(y0, ev.clientY);
        const bottom = Math.max(y0, ev.clientY);
        Object.assign(box.style, {
          left: `${left - r.left}px`,
          top: `${top - r.top}px`,
          width: `${right - left}px`,
          height: `${bottom - top}px`,
        });
        const hit = new Set(base);
        for (const n of tl.querySelectorAll('.clip')) {
          const c = n.getBoundingClientRect();
          if (c.right > left && c.left < right && c.bottom > top && c.top < bottom) hit.add(n.dataset.clip);
        }
        selection.clear();
        for (const id of hit) selection.add(id);
        paintSelection();
      };
      const onUp = () => {
        body.removeEventListener('pointermove', onMove);
        body.removeEventListener('pointerup', onUp);
        body.removeEventListener('pointercancel', onUp);
        if (box) box.remove();
        else if (!e.shiftKey) selection.clear();
        if (!selection.has(primary)) primary = [...selection][0] ?? null;
        paintSelection();
        renderInspector();
      };
      body.addEventListener('pointermove', onMove);
      body.addEventListener('pointerup', onUp);
      body.addEventListener('pointercancel', onUp);
    });
  }

  /** (Re)draw the clips of every lane without rebuilding the rows. */
  function renderClipsOnly() {
    if (!project) return;
    const anySolo = project.lanes.some((l) => l.solo);
    for (const lane of project.lanes) {
      const body = document.querySelector(`.tl-lane[data-lane="${lane.id}"] .tl-body`);
      if (!body) continue;
      body.querySelectorAll('.clip').forEach((n) => n.remove());
      const heard = anySolo ? lane.solo : !lane.muted;
      for (const clip of lane.clips) body.append(renderClip(clip, heard));
    }
  }

  function renderClip(clip, heard) {
    const info = stemInfo(clip.stem);
    const meta = songs.get(clip.songId);
    const el = document.createElement('div');
    el.className = 'clip';
    el.dataset.clip = clip.id;
    el.classList.toggle('selected', selection.has(clip.id));
    el.classList.toggle('off', !heard);
    el.classList.toggle('missing', !meta);
    el.style.setProperty('--c', `var(${info.color})`);
    placeClip(el, clip);
    el.innerHTML =
      '<canvas></canvas><div class="clip-auto"></div><span class="clip-label"></span>' +
      '<span class="clip-edge l" data-edge="start" title="Rogner le début"></span>' +
      '<span class="clip-edge r" data-edge="end" title="Rogner la fin"></span>' +
      '<span class="clip-loop" data-edge="loop" title="Boucler : tirer pour répéter le clip">↻</span>';
    const rate = clipRate(project, clip);
    const tags = [];
    if (Math.abs(rate - 1) > 1e-4) tags.push(fmtRate(rate));
    const ratio = clipTempoRatio(project, clip);
    if (ratio !== 1) tags.push(ratio === 2 ? 'double temps' : 'demi-temps');
    if (clip.semitones) tags.push(`${clip.semitones > 0 ? '+' : ''}${clip.semitones} dt`);
    const unsynced = !clip.follow && clip.sourceBpm && Math.abs(clip.sourceBpm - project.bpm) > 0.5;
    if (unsynced) tags.push(`${clip.sourceBpm} BPM ≠ ${project.bpm}`);
    if (clip.follow && !clip.sourceBpm) tags.push('tempo inconnu');
    for (const k of ['hp', 'lp']) {
      const pts = clip.auto[k];
      if (pts.length > 1) tags.push(`${k === 'hp' ? 'PH' : 'PB'} auto`);
      else if (pts.length === 1 && !filterOpen(k, pts[0][1])) tags.push(`${k === 'hp' ? 'PH' : 'PB'} ${fmtHz(filterFreq(pts[0][1]))}`);
    }
    el.querySelector('.clip-label').textContent = [clipName(clip, meta), ...tags].join(' · ');
    el.classList.toggle('mismatch', Boolean(unsynced) || Math.abs(rate - 1) > RATE_WARNING);
    el.classList.toggle('rendering', needsRender(project, clip) && pending.has(renderKey(project, clip)));
    wireClipDrag(el, clip);
    drawAuto(el, clip);
    // Mini waveform once the source is decoded.
    const src = sources.get(`${clip.songId}:${clip.stem}`);
    src?.then((s) => drawClipWave(el.querySelector('canvas'), s.peaks, clip, s.buffer.duration), () => {});
    if (needsRender(project, clip)) getRendered(clip).catch(() => {});
    return el;
  }

  function placeClip(el, clip) {
    const { start, end } = clipBeats(project, clip);
    el.style.left = `${start * pxPerBeat}px`;
    el.style.width = `${Math.max(4, (end - start) * pxPerBeat)}px`;
  }

  function drawClipWave(canvas, peaks, clip, sourceDuration) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.min(8000, Math.round(canvas.clientWidth * dpr)));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    const a0 = (clip.offset / sourceDuration) * peaks.length;
    const span = (clip.length / sourceDuration) * peaks.length;
    const mid = h / 2;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(a0 + (x * span) / w);
      const b = Math.max(a + 1, Math.floor(a0 + ((x + 1) * span) / w));
      let m = 0;
      for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
      const bar = Math.max(0.5, Math.min(1, m) * mid);
      ctx.fillRect(x, mid - bar, 1, 2 * bar);
    }
  }

  /**
   * Draw the automation curve of the edited parameter over a clip (in clip
   * mode, the volume curve if there is one, not editable).
   */
  function drawAuto(el, clip) {
    const box = el.querySelector('.clip-auto');
    const param = editMode !== 'clips' ? editMode : clip.auto.gain.length ? 'gain' : null;
    box.innerHTML = '';
    box.classList.toggle('editing', editMode !== 'clips');
    if (!param) return;
    box.dataset.param = param;
    const pts = clip.auto[param];
    const def = AUTO_DEFAULT[param];
    const end = clip.offset + clip.length;
    const x = (s) => ((s - clip.offset) / clip.length) * 100;
    const inside = pts.map((p, i) => [...p, i]).filter(([s]) => s >= clip.offset - 1e-9 && s <= end + 1e-9);
    const line = [
      [0, autoValueAt(pts, clip.offset, def)],
      ...inside.map(([s, v]) => [x(s), v]),
      [100, autoValueAt(pts, end, def)],
    ];
    box.innerHTML =
      '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' +
      `<polyline vector-effect="non-scaling-stroke" points="${line.map(([px, v]) => `${px},${(1 - v) * 100}`).join(' ')}"/></svg>`;
    if (editMode === 'clips') return;
    for (const [s, v, i] of inside) {
      const dot = document.createElement('span');
      dot.className = 'auto-pt';
      dot.dataset.pt = String(i);
      dot.style.left = `${x(s)}%`;
      dot.style.top = `${(1 - v) * 100}%`;
      dot.title = `${AUTO_LABELS[param]} : ${autoText(param, v)}`;
      box.append(dot);
    }
  }

  /**
   * Automation mode: a press on a clip adds a point and drags it; a press on
   * a point drags it (Shift: vertical only); Alt + click or a double click
   * removes it. One undo step per gesture.
   */
  function editAuto(e, el, clip) {
    const param = editMode;
    if (!(selection.size === 1 && selection.has(clip.id))) selectOnly([clip.id]);
    const box = el.querySelector('.clip-auto');
    const rect = box.getBoundingClientRect();
    const clamp = (v) => Math.min(1, Math.max(0, v));
    const at = (ev) => ({
      sec: clip.offset + clamp((ev.clientX - rect.left) / rect.width) * clip.length,
      v: clamp(1 - (ev.clientY - rect.top) / rect.height),
    });
    const dot = e.target.closest('.auto-pt');
    let i;
    let added = false;
    if (dot) {
      i = Number(dot.dataset.pt);
      if (e.altKey) {
        removeAutoPoint(clip, param, i);
        afterAutoEdit(el, clip);
        return;
      }
    } else {
      if (e.altKey) return; // Alt + click is for removing points
      const p = at(e);
      i = addAutoPoint(clip, param, p.sec, p.v);
      added = true;
      drawAuto(el, clip);
    }
    hint(`${AUTO_LABELS[param]} : ${autoText(param, clip.auto[param][i][1])}`);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // synthetic or already released pointer
    }
    const sec0 = clip.auto[param][i][0];
    let moved = false;
    const onMove = (ev) => {
      if (!moved && Math.abs(ev.clientX - e.clientX) < 2 && Math.abs(ev.clientY - e.clientY) < 2) return;
      moved = true;
      const p = at(ev);
      moveAutoPoint(clip, param, i, ev.shiftKey ? sec0 : p.sec, p.v);
      drawAuto(el, clip);
      hint(`${AUTO_LABELS[param]} : ${autoText(param, clip.auto[param][i][1])}`);
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      if (moved || added) afterAutoEdit(el, clip);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  }
  function afterAutoEdit(el, clip) {
    drawAuto(el, clip);
    // Filter tags in the label may change: redraw the clips.
    renderClipsOnly();
    renderInspector();
    changed();
  }

  function setEditMode(mode) {
    editMode = EDIT_MODES.includes(mode) ? mode : 'clips';
    $('mx-mode').value = editMode;
    $('mx-timeline').classList.toggle('auto-mode', editMode !== 'clips');
    renderClipsOnly();
    hint(editMode === 'clips' ? '' : `Automation du ${AUTO_LABELS[editMode].toLowerCase()} : cliquez sur un clip pour ajouter un point, Alt + clic pour en supprimer.`);
  }
  $('mx-mode').addEventListener('change', () => setEditMode($('mx-mode').value));
  $('mx-limiter').addEventListener('change', () => {
    project.limiter = $('mx-limiter').checked;
    changed();
  });

  // Drag a clip: horizontal move snapped to the grid (Alt = free), vertical
  // move to another lane; the whole selection moves together. Shift or Ctrl
  // + click adds or removes a clip from the selection. A click without
  // movement selects the clip alone.
  function wireClipDrag(el, clip) {
    el.addEventListener('dblclick', (e) => {
      const dot = e.target.closest?.('.auto-pt');
      if (!dot || editMode === 'clips') return;
      removeAutoPoint(clip, editMode, Number(dot.dataset.pt));
      afterAutoEdit(el, clip);
    });
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      document.activeElement?.blur?.();
      if (editMode !== 'clips' && !(e.shiftKey || e.ctrlKey || e.metaKey)) {
        editAuto(e, el, clip);
        return;
      }
      const edge = e.target.dataset?.edge;
      if (edge) {
        dragEdge(e, el, clip, edge);
        return;
      }
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (selection.has(clip.id)) selection.delete(clip.id);
        else {
          selection.add(clip.id);
          primary = clip.id;
        }
        if (!selection.has(primary)) primary = [...selection][0] ?? null;
        paintSelection();
        renderInspector();
        return;
      }
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // synthetic or already released pointer
      }
      const wasSelected = selection.has(clip.id);
      if (!wasSelected) selection.clear();
      selection.add(clip.id);
      primary = clip.id;
      paintSelection();
      const group = [...selection];
      const starts = new Map(group.map((id) => [id, findClip(project, id).clip.start]));
      const lane0 = project.lanes.indexOf(findClip(project, clip.id).lane);
      const x0 = e.clientX;
      let moved = false;
      let laneDelta = 0;
      const onMove = (ev) => {
        const dx = ev.clientX - x0;
        if (!moved && Math.abs(dx) < 3 && Math.abs(ev.clientY - e.clientY) < 3) return;
        moved = true;
        const raw = starts.get(clip.id) + dx / pxPerBeat;
        const target = ev.altKey ? Math.max(0, raw) : snapBeat(raw, $('mx-snap').value, project.beatsPerBar);
        for (const [id, start] of starts) findClip(project, id).clip.start = start;
        moveClips(project, group, target - starts.get(clip.id));
        for (const id of group) {
          const n = document.querySelector(`#mx-timeline .clip[data-clip="${id}"]`);
          if (n) n.style.left = `${findClip(project, id).clip.start * pxPerBeat}px`;
        }
        const under = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => n.classList?.contains('tl-lane'));
        const idx = under ? project.lanes.findIndex((l) => l.id === under.dataset.lane) : -1;
        laneDelta = idx >= 0 ? idx - lane0 : 0;
        document.querySelectorAll('.tl-lane.target').forEach((n) => n.classList.remove('target'));
        if (laneDelta) under.classList.add('target');
      };
      const onUp = () => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onUp);
        document.querySelectorAll('.tl-lane.target').forEach((n) => n.classList.remove('target'));
        if (moved) {
          if (laneDelta) moveClips(project, group, 0, laneDelta);
          renderClipsOnly();
          changed();
        } else if (wasSelected && group.length > 1) {
          selectOnly([clip.id]);
        }
        renderInspector();
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
    });
  }

  // Drag an edge: trim the start or the end (snapped, Alt = free), or, from
  // the loop handle (top right), repeat the clip up to the pointer.
  function dragEdge(e, el, clip, edge) {
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // synthetic or already released pointer
    }
    selectOnly([clip.id]);
    const body = el.parentElement;
    const orig = { start: clip.start, offset: clip.offset, length: clip.length };
    const sourceDuration = songs.get(clip.songId)?.duration ?? Infinity;
    const beatAt = (ev) => {
      const raw = Math.max(0, (ev.clientX - body.getBoundingClientRect().left) / pxPerBeat);
      return ev.altKey ? raw : snapBeat(raw, $('mx-snap').value, project.beatsPerBar);
    };
    let moved = false;
    let ghost = null;
    let loopEnd = 0;
    const onMove = (ev) => {
      if (!moved && Math.abs(ev.clientX - e.clientX) < 3) return;
      moved = true;
      if (edge === 'loop') {
        const { end } = clipBeats(project, clip);
        loopEnd = Math.max(end, beatAt(ev));
        if (!ghost) {
          ghost = document.createElement('div');
          ghost.className = 'loop-ghost';
          ghost.style.setProperty('--c', el.style.getPropertyValue('--c'));
          body.append(ghost);
        }
        ghost.style.left = `${end * pxPerBeat}px`;
        ghost.style.width = `${(loopEnd - end) * pxPerBeat}px`;
        return;
      }
      Object.assign(clip, orig);
      trimClip(project, clip, edge, beatAt(ev), sourceDuration);
      placeClip(el, clip);
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      ghost?.remove();
      if (!moved) return;
      if (edge === 'loop') {
        const ids = loopClip(project, clip.id, loopEnd);
        if (!ids.length) return;
        render();
      } else {
        renderClipsOnly();
        renderInspector();
      }
      changed();
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  }

  // --- Clip commands: split, copy, cut, paste, duplicate ---
  function hint(text) {
    $('mx-export-status').textContent = text;
  }

  /** Select `ids` and redraw (after commands that add clips or lanes). */
  function selectAndRender(ids) {
    selection.clear();
    for (const id of ids) selection.add(id);
    primary = ids[0] ?? null;
    render();
    changed();
  }

  /** Split the selected clips (or, with no selection, every clip) at the playhead. */
  function splitAtPlayhead() {
    const sec = playheadSec();
    const targets = selection.size ? [...selection] : project.lanes.flatMap((l) => l.clips.map((c) => c.id));
    const rights = targets.map((id) => splitClip(project, id, sec)).filter(Boolean);
    if (!rights.length) {
      hint('Pour scinder, placez la tête de lecture sur un clip (clic sur la règle des mesures).');
      return;
    }
    hint('');
    selectAndRender(rights.map((c) => c.id));
  }

  function copySelection() {
    if (!selection.size) return false;
    clipboard = copyClips(project, [...selection]);
    const n = clipboard.items.length;
    hint(`${n} clip${n > 1 ? 's' : ''} copié${n > 1 ? 's' : ''}. Ctrl+V colle à la tête de lecture.`);
    return true;
  }

  function cutSelection() {
    if (copySelection()) deleteSelected();
  }

  function paste() {
    if (!clipboard) return;
    const grid = $('mx-snap').value;
    const at = snapBeat(secToBeat(project, playheadSec()), grid === 'off' ? 'off' : 'beat', project.beatsPerBar);
    selectAndRender(pasteClips(project, clipboard, at));
  }

  function duplicateSelection() {
    if (!selection.size) return;
    selectAndRender(duplicateClips(project, [...selection]));
  }

  /** Join pieces of the same clip (after a split, a trim or a duplicate in place). */
  function mergeSelection() {
    if (selection.size < 2) {
      hint('Sélectionnez au moins deux morceaux d\'un même clip pour les fusionner.');
      return;
    }
    const { kept, removed } = mergeClips(project, [...selection]);
    if (!removed) {
      hint('Rien à fusionner : seuls les morceaux d\'un même clip, sur une même ligne et avec les mêmes réglages, se recollent. Pour le reste, utilisez « Figer ».');
      return;
    }
    hint(`${removed + kept.length} morceaux fusionnés en ${kept.length} clip${kept.length > 1 ? 's' : ''}.`);
    for (const id of [...selection]) if (!findClip(project, id)) selection.delete(id);
    primary = kept[0];
    render();
    changed();
  }

  /**
   * Freeze clips into one new audio: rendered offline with their own settings
   * (stretch, transposition, gain, pan, fades), saved in the library, and put
   * in place of the clips, on the highest of their lanes. Lane volume, mute
   * and solo are not included: they still apply to the lane.
   */
  let freezing = false;
  async function freezeClips(ids) {
    const found = ids.map((id) => findClip(project, id)).filter(Boolean);
    if (!found.length || freezing) return;
    const p = project;
    const lane = p.lanes[Math.min(...found.map((f) => p.lanes.indexOf(f.lane)))];
    const first = Math.min(...found.map((f) => f.clip.start));
    const startSec = beatToSec(p, first);
    freezing = true;
    $('mx-freeze').disabled = true;
    try {
      hint(pending.size ? 'Figer : calage des clips…' : 'Figer : rendu…');
      await prepareRenders();
      hint('Figer : rendu…');
      const clips = (await Promise.all(found.map((f) => buildClip(f.clip, startSec)))).filter(Boolean);
      if (!clips.length) throw new Error('sources manquantes');
      const mixed = await renderMix([{ id: 'freeze', clips }]);
      const l = mixed.getChannelData(0).slice();
      const r = mixed.getChannelData(1).slice();
      const { pcm, gain } = await encode('int16fit', { signal: [l, r], ceiling: EXPORT_CEILING }, [l.buffer, r.buffer]);
      if (project !== p || found.some((f) => !findClip(p, f.clip.id))) throw new Error('le projet a changé pendant le rendu');
      const meta = {
        id: newId('frozen'),
        kind: 'frozen',
        name: `${lane.name} (figé)`,
        duration: mixed.duration,
        tracks: ['original'],
        createdAt: Date.now(),
        bytes: pcm.byteLength,
        project: p.id,
        // Tagged with the project tempo and key, so it follows later changes.
        analysis: { auto: null, bpm: p.bpm, tonic: p.key?.tonic ?? null, mode: p.key?.mode ?? null },
      };
      await saveSong(meta, { original: pcm });
      songs.set(meta.id, meta);
      for (const f of found) removeClip(p, f.clip.id);
      const clip = newClip({ songId: meta.id, stem: 'original', start: first, length: mixed.duration, sourceBpm: p.bpm });
      clip.gain = 1 / gain; // a frozen mix that was turned down to fit int16 plays at its level
      lane.clips.push(clip);
      hint(`${found.length} clip${found.length > 1 ? 's' : ''} figé${found.length > 1 ? 's' : ''} en « ${meta.name} » (${fmtTime(mixed.duration)}), ajouté à la bibliothèque.`);
      selectAndRender([clip.id]);
      onLibraryChange();
    } catch (e) {
      hint(`Impossible de figer : ${e.message}`);
    } finally {
      freezing = false;
      $('mx-freeze').disabled = false;
    }
  }
  const freezeSelection = () => freezeClips([...selection]);

  $('mx-merge').addEventListener('click', mergeSelection);
  $('mx-freeze').addEventListener('click', freezeSelection);
  $('mx-split').addEventListener('click', splitAtPlayhead);
  $('mx-duplicate').addEventListener('click', duplicateSelection);

  // --- Inspector ---
  function renderInspector() {
    const clip = primaryClip();
    $('mx-inspector').hidden = !clip;
    if (!clip) return;
    const n = selection.size;
    const meta = songs.get(clip.songId);
    $('mx-clip-title').textContent =
      clipName(clip, meta) + (n > 1 ? ` et ${n - 1} autre${n > 2 ? 's' : ''}` : '');
    const at = beatToSec(project, clip.start);
    $('mx-clip-info').textContent =
      n > 1
        ? `${n} clips sélectionnés : les réglages s'appliquent à tous`
        : `mesure ${(clip.start / project.beatsPerBar + 1).toFixed(2)} · ${at.toFixed(2)} s · durée ${clip.length.toFixed(2)} s` +
          ` · extrait ${fmtTime(clip.offset)}–${fmtTime(clip.offset + clip.length)} du morceau`;
    const rate = clipRate(project, clip);
    $('mx-follow').checked = clip.follow;
    $('mx-follow').disabled = !clip.sourceBpm;
    $('mx-tempo-info').textContent = !clip.sourceBpm
      ? 'Tempo du morceau inconnu : lecture à la vitesse d\'origine.'
      : clip.follow
        ? `${clip.sourceBpm} → ${Math.round(clip.sourceBpm * rate * 10) / 10} BPM (${fmtRate(rate)})` +
          (clipTempoRatio(project, clip) === 2
            ? `, joué en double temps sur ${project.bpm} BPM`
            : clipTempoRatio(project, clip) === 0.5
              ? `, joué en demi-temps sur ${project.bpm} BPM`
              : '') +
          (Math.abs(rate - 1) > RATE_WARNING ? ' : écart important, artefacts probables sur la voix.' : '')
        : `${clip.sourceBpm} BPM, vitesse d'origine.`;
    $('mx-semitones').value = String(clip.semitones);
    $('mx-formants').checked = clip.formants;
    $('mx-formants').disabled = clip.semitones === 0;
    const a = meta?.analysis;
    if (a?.tonic != null) {
      const t = (((a.tonic + clip.semitones) % 12) + 12) % 12;
      const code = camelot(t, a.mode);
      const ref = project.key && camelot(project.key.tonic, project.key.mode);
      $('mx-key-info').textContent =
        `${keyNameFr(t, a.mode)} (${keyName(t, a.mode)} · ${code})` +
        (ref ? (camelotCompatible(code, ref) ? ` · compatible avec ${ref}` : ` · pas compatible avec ${ref}`) : '');
      $('mx-key-info').classList.toggle('bad', Boolean(ref) && !camelotCompatible(code, ref));
      $('mx-suggest').disabled = !ref;
    } else {
      $('mx-key-info').textContent = 'Tonalité inconnue.';
      $('mx-key-info').classList.remove('bad');
      $('mx-suggest').disabled = true;
    }
    $('mx-gain').value = String(clip.gain);
    $('mx-pan').value = String(clip.pan);
    $('mx-fadein').value = String(clip.fadeIn);
    $('mx-fadeout').value = String(clip.fadeOut);
    $('mx-fadein-shape').value = clip.fadeInShape;
    $('mx-fadeout-shape').value = clip.fadeOutShape;
    for (const k of ['hp', 'lp']) {
      const pts = clip.auto[k];
      const v = pts.length === 1 ? pts[0][1] : AUTO_DEFAULT[k];
      $(`mx-${k}`).value = String(v);
      $(`mx-${k}`).disabled = pts.length > 1;
      $(`mx-${k}-info`).textContent = pts.length > 1 ? `automatisé (${pts.length} points)` : filterText(k, v);
    }
    const counts = ['gain', 'hp', 'lp']
      .filter((k) => clip.auto[k].length > 1 || (k === 'gain' && clip.auto.gain.length))
      .map((k) => `${AUTO_LABELS[k].toLowerCase()} ${clip.auto[k].length} point${clip.auto[k].length > 1 ? 's' : ''}`);
    $('mx-auto-info').textContent = counts.length
      ? `Automation : ${counts.join(', ')}.`
      : 'Pas d\'automation (mode d\'édition, touche A, pour en dessiner).';
    $('mx-auto-clear').disabled = !selectedClips().some((c) => c.auto.gain.length || c.auto.hp.length || c.auto.lp.length);
  }
  const filterText = (k, v) => (filterOpen(k, v) ? 'désactivé' : fmtHz(filterFreq(v)));

  /** Apply an inspector edit to every selected clip. */
  const afterClipChange = (merge = null) => {
    renderClipsOnly();
    renderInspector();
    changed({ merge });
  };
  const editSelected = (fn, merge = null) => {
    const clips = selectedClips();
    if (!clips.length) return;
    clips.forEach(fn);
    afterClipChange(merge);
  };
  const bindNumber = (id, key, { min = -Infinity, max = Infinity } = {}) => {
    $(id).addEventListener('change', () => {
      const v = Number($(id).value);
      if (!Number.isFinite(v)) return;
      editSelected((c) => {
        c[key] = Math.min(max, Math.max(min, v));
      });
    });
  };
  bindNumber('mx-gain', 'gain', { min: 0, max: 1.5 });
  bindNumber('mx-pan', 'pan', { min: -1, max: 1 });
  bindNumber('mx-fadein', 'fadeIn', { min: 0 });
  bindNumber('mx-fadeout', 'fadeOut', { min: 0 });
  for (const [id, key] of [
    ['mx-fadein-shape', 'fadeInShape'],
    ['mx-fadeout-shape', 'fadeOutShape'],
  ]) {
    for (const [shape, label] of Object.entries(FADE_SHAPES)) {
      const o = document.createElement('option');
      o.value = shape;
      o.textContent = label;
      $(id).append(o);
    }
    $(id).addEventListener('change', () => {
      const shape = $(id).value;
      editSelected((c) => {
        c[key] = shape;
      });
    });
  }
  // Fixed filters (one point); an automated filter is edited on the timeline.
  for (const k of ['hp', 'lp']) {
    $(`mx-${k}`).addEventListener('input', () => {
      $(`mx-${k}-info`).textContent = filterText(k, Number($(`mx-${k}`).value));
    });
    $(`mx-${k}`).addEventListener('change', () => {
      const v = Number($(`mx-${k}`).value);
      editSelected((c) => {
        if (c.auto[k].length <= 1) setFilter(c, k, v);
      });
    });
  }
  $('mx-auto-clear').addEventListener('click', () => {
    editSelected((c) => {
      c.auto = emptyAuto();
    });
  });
  /** Move the selection by `beats` (and lanes); key presses in a row are one undo step. */
  function moveSelection(beats, lanes = 0) {
    if (!selection.size) return;
    const laneChanged = moveClips(project, [...selection], beats, lanes);
    if (laneChanged) render();
    else {
      renderClipsOnly();
      renderInspector();
    }
    changed({ merge: 'move' });
  }
  $('mx-nudge-l').addEventListener('click', () => moveSelection(secToBeat(project, -0.01)));
  $('mx-nudge-r').addEventListener('click', () => moveSelection(secToBeat(project, 0.01)));
  $('mx-delete').addEventListener('click', deleteSelected);
  $('mx-follow').addEventListener('change', () => {
    const follow = $('mx-follow').checked;
    editSelected((c) => {
      if (c.sourceBpm) c.follow = follow;
    });
  });
  for (let st = -12; st <= 12; st++) {
    const o = document.createElement('option');
    o.value = String(st);
    o.textContent = st === 0 ? '0 (original)' : `${st > 0 ? '+' : ''}${st} demi-ton${Math.abs(st) > 1 ? 's' : ''}`;
    $('mx-semitones').append(o);
  }
  $('mx-formants').addEventListener('change', () => {
    const formants = $('mx-formants').checked;
    editSelected((c) => {
      c.formants = formants;
    });
  });
  $('mx-semitones').addEventListener('change', () => {
    const semitones = Number($('mx-semitones').value);
    editSelected((c) => {
      c.semitones = semitones;
    });
  });
  // Smallest transposition that lands on a Camelot-compatible key (per clip).
  $('mx-suggest').addEventListener('click', () => {
    if (!project.key) return;
    const ref = camelot(project.key.tonic, project.key.mode);
    editSelected((c) => {
      const a = songs.get(c.songId)?.analysis;
      if (a?.tonic == null) return;
      for (const st of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
        if (camelotCompatible(camelot((((a.tonic + st) % 12) + 12) % 12, a.mode), ref)) {
          c.semitones = st;
          break;
        }
      }
    });
  });

  // --- Keyboard shortcuts (Mashups view; never while typing in a field) ---
  const zoom = (k) => {
    pxPerBeat = Math.min(96, Math.max(2, pxPerBeat * k));
    render();
  };
  async function togglePlay() {
    $('mx-play').click();
  }
  async function seekStart() {
    if (player.meta?.kind !== 'mashup' || player.meta.id !== project.id) await loadIntoPlayer();
    player.seek(0);
  }
  /** Grid step of the arrow keys, in beats: the snap setting (free: 10 ms). */
  const arrowStep = (e) => {
    if (e.altKey) return secToBeat(project, 0.01);
    if (e.shiftKey) return project.beatsPerBar;
    const grid = $('mx-snap').value;
    return grid === 'bar' ? project.beatsPerBar : grid === 'beat' ? 1 : secToBeat(project, 0.01);
  };
  function toggleHelp(force) {
    const panel = $('mx-help');
    panel.hidden = force === undefined ? !panel.hidden : !force;
    $('mx-help-btn').setAttribute('aria-expanded', String(!panel.hidden));
  }
  $('mx-help-btn').addEventListener('click', () => toggleHelp());

  document.addEventListener('keydown', (e) => {
    if (!project || document.querySelector('[data-view="mashups"]').hidden) return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && key === 'z') e.shiftKey ? redo() : undo();
    else if (mod && key === 'y') redo();
    else if (mod && key === 'a') selectOnly(project.lanes.flatMap((l) => l.clips.map((c) => c.id)));
    else if (mod && key === 'c') copySelection();
    else if (mod && key === 'x') cutSelection();
    else if (mod && key === 'v') paste();
    else if (mod && key === 'd') duplicateSelection();
    else if (mod) return;
    else if (key === 's') splitAtPlayhead();
    else if (key === 'j') mergeSelection();
    else if (key === 'f') freezeSelection();
    else if (key === 'a') setEditMode(EDIT_MODES[(EDIT_MODES.indexOf(editMode) + 1) % EDIT_MODES.length]);
    else if (key === 'Escape') {
      if (!$('mx-help').hidden) toggleHelp(false);
      else if (editMode !== 'clips') setEditMode('clips');
      else selectOnly([]);
    } else if (key === 'Delete' || key === 'Backspace') deleteSelected();
    else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (!selection.size) return;
      moveSelection((key === 'ArrowLeft' ? -1 : 1) * arrowStep(e));
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (!selection.size) return;
      moveSelection(0, key === 'ArrowUp' ? -1 : 1);
    } else if (e.code === 'Space') {
      if (e.target.closest('button')) return; // the focused button handles it
      togglePlay();
    } else if (key === 'Home') seekStart();
    else if (key === '+' || key === '=') zoom(1.5);
    else if (key === '-') zoom(1 / 1.5);
    else if (key === '?') toggleHelp();
    else return;
    e.preventDefault();
  });

  // --- Header controls ---
  $('mx-name').addEventListener('change', () => {
    project.name = $('mx-name').value.trim() || 'Sans titre';
    if (player.meta?.kind === 'mashup' && player.meta.id === project.id) player.meta.title = project.name;
    changed({ audio: false });
  });
  $('mx-bpm').addEventListener('change', () => {
    const v = Number($('mx-bpm').value);
    if (!(v >= 40 && v <= 250)) {
      $('mx-bpm').value = String(project.bpm);
      return;
    }
    // Clips keep their bar/beat position; their seconds change with the tempo.
    project.bpm = Math.round(v * 10) / 10;
    render();
    changed();
  });
  // Project key: reference for the Camelot compatibility of the clips.
  {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '—';
    $('mx-key').append(none);
    const keys = [];
    for (const mode of ['major', 'minor']) for (let t = 0; t < 12; t++) keys.push({ t, mode, code: camelot(t, mode) });
    keys.sort((a, b) => parseInt(a.code, 10) - parseInt(b.code, 10) || a.code.localeCompare(b.code));
    for (const k of keys) {
      const o = document.createElement('option');
      o.value = `${k.t}:${k.mode}`;
      o.textContent = `${k.code} · ${keyName(k.t, k.mode)}`;
      $('mx-key').append(o);
    }
  }
  for (const [id, p] of Object.entries(STRETCH_PRESETS)) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = p.label;
    $('mx-quality').append(o);
  }
  $('mx-quality').addEventListener('change', () => {
    project.stretchPreset = $('mx-quality').value;
    renderClipsOnly();
    changed();
  });
  $('mx-key').addEventListener('change', () => {
    const v = $('mx-key').value;
    project.key = v ? { tonic: Number(v.split(':')[0]), mode: v.split(':')[1] } : null;
    renderInspector();
    changed({ audio: false });
  });
  $('mx-zoom-in').addEventListener('click', () => zoom(1.5));
  $('mx-zoom-out').addEventListener('click', () => zoom(1 / 1.5));
  $('mx-new').addEventListener('click', async () => {
    await flushSave();
    const p = newProject();
    await saveProject(p);
    await openProject(p);
    renderProjects();
  });

  // --- Playhead (display only; audio runs on the AudioContext clock) ---
  let raf = 0;
  function renderPlayhead() {
    const ph = $('mx-ph');
    if (!ph) return;
    const on = player.meta?.kind === 'mashup' && player.meta.id === project?.id;
    ph.hidden = !on;
    if (on) ph.style.left = `${HEAD_W + secToBeat(project, player.position) * pxPerBeat}px`;
    $('mx-play').textContent = on && player.playing ? 'Pause' : 'Écouter';
  }
  /** Gain reduction of the limiter while playing (display only). */
  function renderLimiter() {
    const on = player.meta?.kind === 'mashup' && player.playing && project?.limiter;
    const g = on ? player.limiterGain : 1;
    const text = g < 0.995 ? `${fmtDb(g)} dB` : '';
    if ($('mx-limiter-info').textContent !== text) $('mx-limiter-info').textContent = text;
  }
  function tick() {
    renderPlayhead();
    renderLimiter();
    raf = requestAnimationFrame(tick);
  }
  player.addEventListener('change', () => {
    cancelAnimationFrame(raf);
    renderPlayhead();
    renderLimiter();
    if (player.playing && player.meta?.kind === 'mashup') raf = requestAnimationFrame(tick);
  });

  restore().catch((e) => log(`Mashup : ouverture impossible (${e.message}).`));
  return {
    /** Refresh the source list (after a separation or a library change). */
    refresh: renderSources,
  };
}

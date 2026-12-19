// Installable, offline app: update banner, install button and offline status
// (Réglages). The service worker itself is src/sw.js, registered by
// public/sw-register.js in the production build only.

const $ = (id) => document.getElementById(id);
/** Registration promise set by sw-register.js (absent in dev). */
const registration = () => window.__chimereSW ?? Promise.resolve(null);
let installPrompt = null;

export function initPwa() {
  // Install button (Chrome, Edge): the browser's prompt, kept for a click.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    showAppStatus();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    showAppStatus();
  });
  $('install').addEventListener('click', async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    await prompt.userChoice.catch(() => null);
    showAppStatus();
  });

  registration().then((reg) => {
    if (!reg) return;
    // Cache the large files (ONNX Runtime WASM) once the worker is active.
    navigator.serviceWorker.ready.then((r) => r.active?.postMessage({ type: 'warm' }));
    // A new deploy installs a worker that waits: offer to switch.
    const offer = () => {
      if (reg.waiting && navigator.serviceWorker.controller) $('update').hidden = false;
    };
    offer();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => w.state === 'installed' && offer());
    });
    $('update-btn').addEventListener('click', () => {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      reg.waiting?.postMessage({ type: 'skip' });
    });
    // Look for a new version now and then while the app stays open (UI timer).
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  });
}

/** Ask the active service worker how much of this build is cached. */
async function workerStatus() {
  const reg = await registration();
  const active = reg?.active;
  if (!active) return null;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve(e.data);
    active.postMessage({ type: 'status' }, [channel.port2]);
    setTimeout(() => resolve(null), 2000); // UI only
  });
}

/** Fill the "Application" card of Réglages. */
export async function showAppStatus({ modelCached = null } = {}) {
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  $('install').hidden = installed || !installPrompt;
  const lines = [];
  if (installed) lines.push('Ouverte en application installée.');
  else if (!installPrompt) lines.push('Pour l\'installer, passez par le menu du navigateur (« Installer », « Ajouter à l\'écran d\'accueil » ou « Ajouter au Dock »).');
  if (!('serviceWorker' in navigator)) {
    lines.push('Ce navigateur ne permet pas l\'usage hors ligne.');
  } else if (!window.__chimereSW) {
    lines.push('Mode développement : pas de cache hors ligne.');
  } else {
    const s = await workerStatus();
    if (!s) lines.push('Cache hors ligne en préparation…');
    else {
      const done = s.cached === s.total;
      lines.push(
        done
          ? `Version ${s.version}, disponible hors ligne.`
          : `Version ${s.version}, mise en cache en cours (${s.cached} fichiers sur ${s.total}).`,
      );
      if (modelCached === false) lines.push('Pour séparer hors ligne, il faut aussi le modèle : il se télécharge à la première séparation.');
    }
  }
  $('app-status').textContent = lines.join(' ');
}

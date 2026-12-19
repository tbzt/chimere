// Registers the service worker (sw.js) as early as possible. Only included in
// the production build. On the first visit the page is not cross-origin
// isolated yet: it reloads once, when the worker takes control.
(() => {
  const sw = navigator.serviceWorker;
  if (!sw || !window.isSecureContext) return;
  const GUARD = 'chimere-sw-reload';
  if (window.crossOriginIsolated) sessionStorage.removeItem(GUARD);
  const reloadOnce = () => {
    if (window.crossOriginIsolated || sessionStorage.getItem(GUARD)) return;
    sessionStorage.setItem(GUARD, '1');
    location.reload();
  };
  if (!sw.controller) sw.addEventListener('controllerchange', reloadOnce, { once: true });
  window.__chimereSW = sw.register('./sw.js').then(
    (reg) => {
      if (reg.active && !sw.controller) reloadOnce();
      return reg;
    },
    (e) => {
      console.error('Service worker non enregistré :', e);
      return null;
    },
  );
})();

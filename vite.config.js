import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, defaultClientConditions } from 'vite';

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Files above this size are cached after the install, not during it. */
const LAZY_BYTES = 2e6;

/**
 * Production only: emits sw.js (src/sw.js with the list of this build's files
 * and a version derived from their content) and adds its registration script
 * to the page. In dev, Vite sends the COOP/COEP headers itself.
 */
function serviceWorker() {
  return {
    name: 'chimere-service-worker',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: './sw-register.js' }, injectTo: 'head-prepend' }];
    },
    generateBundle(_, bundle) {
      const hash = createHash('sha256');
      const files = [];
      for (const f of Object.values(bundle)) {
        const data = f.type === 'chunk' ? f.code : f.source;
        hash.update(f.fileName).update(data);
        files.push({ name: f.fileName, size: data.length });
      }
      for (const name of readdirSync('public')) {
        if (name === 'sw.js') continue;
        hash.update(name).update(readFileSync(`public/${name}`));
        files.push({ name, size: 0 });
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
      const url = (name) => (name === 'index.html' ? './index.html' : `./${name}`);
      const build = {
        version: hash.digest('hex').slice(0, 12),
        core: files.filter((f) => f.size < LAZY_BYTES).map((f) => url(f.name)),
        lazy: files.filter((f) => f.size >= LAZY_BYTES).map((f) => url(f.name)),
      };
      const template = readFileSync('src/sw.js', 'utf8');
      const slot = 'const BUILD = self.__BUILD__;';
      if (!template.includes(slot)) this.error(`src/sw.js: "${slot}" introuvable`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template.replace(slot, `const BUILD = ${JSON.stringify(build)};`) });
    },
  };
}

export default defineConfig({
  plugins: [serviceWorker()],
  // Relative base so the build works under https://<user>.github.io/<repo>/
  base: './',
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  // Use the onnxruntime-web build that loads its Emscripten glue (.mjs) from a
  // separate file. Multithreaded WASM spawns pthread workers from that glue's
  // URL; with the self-contained build they would re-run our bundled worker
  // chunk instead and never initialise (session creation hangs).
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions] },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});

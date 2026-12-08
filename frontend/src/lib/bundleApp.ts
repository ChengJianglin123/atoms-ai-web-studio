import * as esbuild from 'esbuild-wasm';

/** Compiles the generated React + TypeScript source in the browser into one runnable HTML file. */
let ready: Promise<void> | null = null;
const WASM_SOURCES = [`${import.meta.env.BASE_URL}esbuild.wasm`, 'https://unpkg.com/esbuild-wasm@0.24.2/esbuild.wasm', 'https://cdn.jsdelivr.net/npm/esbuild-wasm@0.24.2/esbuild.wasm'];

/** Loads the compiler binary, skipping any source that returns HTML instead of real WebAssembly. */
async function loadWasm(): Promise<WebAssembly.Module> {
  const tried: string[] = [];
  for (const url of WASM_SOURCES) {
    try {
      const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
      if (buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d) return await WebAssembly.compile(buf);
      tried.push(`${url} 返回的不是 WebAssembly 文件`);
    } catch (e) { tried.push(`${url} ${e instanceof Error ? e.message : String(e)}`); }
  }
  throw new Error(`编译器加载失败：${tried.join('；')}`);
}

const init = () => (ready ??= loadWasm().then((wasmModule) => esbuild.initialize({ wasmModule, worker: true }))
  .catch((e) => { ready = null; throw e; }));

const REACT = 'https://esm.sh/react@18.3.1';
const IMPORT_MAP = {
  imports: {
    react: REACT,
    'react/jsx-runtime': `${REACT}/jsx-runtime`,
    'react-dom': 'https://esm.sh/react-dom@18.3.1?deps=react@18.3.1',
    'react-dom/client': 'https://esm.sh/react-dom@18.3.1/client?deps=react@18.3.1',
  },
};
const EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.css', '.json', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];

function join(dir: string, rel: string): string {
  const parts = dir.split('/');
  for (const seg of rel.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg) parts.push(seg);
  }
  return parts.join('/');
}

export async function bundleApp(files: { path: string; content: string }[], title = 'App'): Promise<string> {
  await init();
  const fs = new Map(files.map((f) => [f.path, f.content]));
  const entry = fs.has('frontend/src/main.tsx') ? 'frontend/src/main.tsx' : [...fs.keys()].find((k) => /src\/main\.[jt]sx?$/.test(k));
  if (!entry) throw new Error('构建失败：缺少入口文件 frontend/src/main.tsx');
  let result: esbuild.BuildResult;
  try {
    result = await esbuild.build({
      entryPoints: [entry], bundle: true, write: false, format: 'esm', outdir: 'out', jsx: 'automatic', target: 'es2020',
      logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
      external: Object.keys(IMPORT_MAP.imports),
      plugins: [{
        name: 'memfs',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            if (a.kind === 'entry-point') return { path: a.path, namespace: 'mem' };
            if (!a.path.startsWith('.') && !a.path.startsWith('/')) {
              if (a.path in IMPORT_MAP.imports) return { path: a.path, external: true };
              return { errors: [{ text: `不支持的第三方包「${a.path}」，只能使用 react 与 react-dom` }] };
            }
            const base = a.path.startsWith('/') ? `frontend${a.path}` : join(a.importer.split('/').slice(0, -1).join('/'), a.path);
            const hit = EXTS.map((e) => base + e).find((p) => fs.has(p));
            return hit ? { path: hit, namespace: 'mem' } : { errors: [{ text: `找不到被引用的文件「${a.path}」（在 ${a.importer} 中）` }] };
          });
          b.onLoad({ filter: /.*/, namespace: 'mem' }, (a) => {
            const ext = a.path.split('.').pop() || 'tsx';
            const loader = (['tsx', 'ts', 'jsx', 'js', 'css', 'json'].includes(ext) ? ext : 'tsx') as esbuild.Loader;
            return { contents: fs.get(a.path) ?? '', loader, resolveDir: a.path.split('/').slice(0, -1).join('/') };
          });
        },
      }],
    });
  } catch (e) {
    const errs = (e as { errors?: esbuild.Message[] }).errors;
    const detail = errs?.length
      ? errs.slice(0, 5).map((m) => `${m.location ? `${m.location.file}:${m.location.line}:${m.location.column} ` : ''}${m.text}`).join('\n')
      : String(e);
    throw new Error(`构建失败：\n${detail}`);
  }
  const out = result.outputFiles || [];
  const js = out.filter((o) => o.path.endsWith('.js')).map((o) => o.text).join('\n').replace(/<\/script/gi, '<\\/script');
  const css = out.filter((o) => o.path.endsWith('.css')).map((o) => o.text).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title.replace(/</g, '&lt;')}</title>
<script type="importmap">${JSON.stringify(IMPORT_MAP)}</script>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${js}</script>
</body>
</html>`;
}

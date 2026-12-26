import { readdir, readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, extname, relative } from 'node:path';
import * as esbuild from 'esbuild';
import { labNames, labShellHTML } from './lab.js';

const SRC = 'site';
const OUT = 'dist';

// Each outfile must keep its source's relative path so index.html's <script src>
// resolves in both dev (site/) and prod (dist/) without rewriting the HTML.
const JS_ENTRIES = [
  { entry: 'site/src/main.js', outfile: 'dist/src/main.js' },
  // Its own entry rather than esbuild's new-Worker(new URL) auto-detection:
  // that path needs outdir/splitting, but this build is one outfile per entry to
  // keep each source's relative path. With the outfile mirroring the source's,
  // the literal spawn URL resolves the same against dist/ and site/.
  { entry: 'site/src/engine/worker.js', outfile: 'dist/src/engine/worker.js' },
];
const LABS = await labNames();
for (const name of LABS) {
  for (const file of ['main.js', 'worker.js']) {
    JS_ENTRIES.push({ entry: `site/lab/${name}/${file}`, outfile: `dist/lab/${name}/${file}` });
  }
}

const CSS_ENTRIES = [
  { entry: 'site/css/theme.css', outfile: 'dist/css/theme.css' },
  { entry: 'site/css/app.css', outfile: 'dist/css/app.css' },
];

// The copy walk skips these so raw sources don't clobber esbuild's minified output.
const ESBUILD_OWNED = ['src', 'css'];

const kb = n => `${(n / 1024).toFixed(1)} KB`;

await rm(OUT, { recursive: true, force: true });

// What the worker saves to IndexedDB keys on the code that computes it, a module and
// all it imports, so only a change to that code throws users' saved copies away;
// hashing the whole site would miss on every deploy.
async function buildId(...modules) {
  const paths = new Set();
  for (const module of modules) {
    const { metafile } = await esbuild.build({
      entryPoints: [`site/src/engine/${module}.js`], bundle: true, format: 'esm', write: false, metafile: true,
    });
    for (const path of Object.keys(metafile.inputs)) paths.add(path);
  }
  const hash = createHash('sha256');
  for (const path of [...paths].sort()) hash.update(path).update(await readFile(path));
  return hash.digest('hex').slice(0, 16);
}

// The worker hands these to the modules below at boot, so nothing imports them.
const INJECTED_DATA = ['common-words-data', 'spellings-data', 'space-out-bigrams-data'];
const define = {
  __GRAWLIX_PARSE_BUILD_ID__: JSON.stringify(await buildId('sources')),
  __GRAWLIX_ARTIFACT_BUILD_IDS__: JSON.stringify({
    'space-out/readings': await buildId('space-out', ...INJECTED_DATA),
    'spoonerisms/index': await buildId('tools/spoonerisms', ...INJECTED_DATA),
    'stress-shift/index': await buildId('tools/stress_shift', ...INJECTED_DATA),
  }),
};

for (const { entry, outfile } of JS_ENTRIES) {
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    minify: true,
    sourcemap: true,
    define,
  });
  const src = await readFile(entry, 'utf8');
  const out = await readFile(outfile, 'utf8');
  console.log(`bundled  ${relative(SRC, entry)}: ${kb(src.length)} → ${kb(out.length)} (+ source map)`);
}

for (const { entry, outfile } of CSS_ENTRIES) {
  await esbuild.build({ entryPoints: [entry], outfile, minify: true });
  const src = await readFile(entry, 'utf8');
  const out = await readFile(outfile, 'utf8');
  const pct = ((1 - out.length / src.length) * 100).toFixed(1);
  console.log(`minified ${relative(SRC, entry)}: ${kb(src.length)} → ${kb(out.length)} (−${pct}%)`);
}

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const from = join(dir, entry.name);
    const rel = relative(SRC, from);
    if (entry.isDirectory()) {
      if (ESBUILD_OWNED.includes(rel)) continue;
      if (dirname(rel) === 'lab' && !LABS.includes(entry.name)) continue;
      await walk(from);
      continue;
    }
    // A lab's modules are bundled into its entries, and its shell is generated below.
    if (rel.startsWith('lab/') && (extname(entry.name) === '.js' || entry.name === 'index.html')) continue;
    const to = join(OUT, rel);
    await mkdir(join(to, '..'), { recursive: true });
    await copyFile(from, to);
    console.log(`copied   ${rel}`);
  }
}

await walk(SRC);

const indexHTML = await readFile(join(SRC, 'index.html'), 'utf8');
for (const name of LABS) {
  await writeFile(join(OUT, 'lab', name, 'index.html'), labShellHTML(indexHTML, name));
  console.log(`built    lab/${name}/index.html`);
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';

// The scripts import app internals and only run by hand, so a rename in the app
// breaks them with nothing to say so. Bundling resolves every import without
// running a script.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test("every script's imports resolve", async () => {
  const entryPoints = readdirSync(join(root, 'scripts'), { recursive: true })
    .filter(f => /\.m?js$/.test(f)).map(f => join('scripts', f));
  assert.ok(entryPoints.length > 20, `expected to find the scripts, found ${entryPoints.length}`);
  const { errors, warnings } = await esbuild.build({
    absWorkingDir: root, entryPoints, bundle: true, write: false, outdir: 'unused',
    format: 'esm', platform: 'node', packages: 'external', logLevel: 'silent',
  }).catch(e => e);
  const missing = warnings.filter(w => w.id === 'import-is-undefined');
  assert.deepEqual([...errors, ...missing].map(m => `${m.location?.file}:${m.location?.line}: ${m.text}`), []);
});

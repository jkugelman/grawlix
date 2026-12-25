import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TOOLS } from '../../site/src/engine/tools.js';

test('every tool has a spec named for its key', () => {
  const missing = Object.keys(TOOLS).filter(key => !existsSync(new URL(`./tools/${key}.test.js`, import.meta.url)));
  assert.deepEqual(missing, []);
});

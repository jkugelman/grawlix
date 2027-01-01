import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, hasAllToggle } from '../../../site/src/engine/tools.js';
import { setCmuDict } from '../../../site/src/engine/cmu-dict.js';
import { setUnigramCorpus, invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { run } from './harness.js';

// A plain object used as a table answers these with JavaScript's own properties.
const NAMES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];
const SOUNDS = {
  CONSTRUCTOR: ['K AH0 N S T R AH1 K T ER0'], TOSTRING: ['T UW1 S T R IH2 NG'], VALUEOF: ['V AE1 L Y UW0 AH2 V'],
  HASOWNPROPERTY: ['HH AE1 Z OW1 N P R AA1 P ER0 T IY0'], PROTO: ['P R OW1 T OW0'],
  SET: ['S EH1 T'], TEAM: ['T IY1 M'], POINTS: ['P OY1 N T S'],
};
const ENTRIES = ['set', 'team', 'points', ...NAMES.flatMap(name => {
  const word = name.toLowerCase().replaceAll('_', '');
  return [name, word, `${name} set`, `${word}set`, `set${word}`, `team${word}points`];
})];

function paramSets(def) {
  const typed = def.params.find(p => !p.choices && p.type !== 'checkbox');
  const typedAs = text => (typed ? { [typed.key]: typed.repeat ? [text] : text } : {});
  return [
    ...['set', 'constructor', 'toString', '__proto__', 'constructor set'].map(typedAs),
    ...def.params.filter(p => p.choices).flatMap(p => [...p.choices.map(c => c.value), 'constructor'].map(value => ({ ...typedAs('set'), [p.key]: value }))),
    ...(def.findReplace ? [{ ...typedAs('set'), replace: 'constructor' }] : []),
  ];
}

for (const [tool, def] of Object.entries(TOOLS)) {
  test(`${tool} takes entries and values named like built-in properties`, async t => {
    setCmuDict(SOUNDS);
    setUnigramCorpus(Object.fromEntries(Object.keys(SOUNDS).map(word => [word.toLowerCase(), -3])), -8);
    t.after(invalidateUnigramCorpus);
    const logged = t.mock.method(console, 'error', () => {});   // a failing tool logs and the run goes on
    for (const params of paramSets(def)) {
      for (const grouped of hasAllToggle(def) ? [false, true] : [false]) {
        await run(ENTRIES, [{ tool, params, grouped }]);
        assert.deepEqual(logged.mock.calls.map(c => c.arguments.map(String)), [], JSON.stringify({ params, grouped }));
      }
    }
  });
}

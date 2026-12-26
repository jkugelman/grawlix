import { test } from 'node:test';
import assert from 'node:assert/strict';
import { familyKey, collectRowVocab, inflectForms, generateRelativeNorms, configureCommonWords, configureSpellings } from '../../site/src/engine/morphology.js';
import { COMMON_WORDS, LEMMA_BASES } from '../../site/src/engine/common-words-data.js';
import { SPELLINGS } from '../../site/src/engine/spellings-data.js';

configureCommonWords(COMMON_WORDS, LEMMA_BASES);
configureSpellings(SPELLINGS);

const GROUPS = [
  ['eat', 'eats', 'eating', 'ate', 'eaten'],
  ['do', 'does', 'doing', 'did', 'done'],
  ['go', 'goes', 'going', 'went', 'gone'],
  ['run', 'runs', 'running', 'ran'],
  ['cat', 'cats'],
  ['party', 'parties'],
  ['child', 'children'],
  ['knife', 'knives'],
  ['have a go at', 'has a go at', 'had a go at', 'having a go at'],
  ['eat up', 'ate up', 'eats up', 'eating up'],
  ['best', 'the best'],
  ['bit', 'a bit'],
  ['octopus', 'octopi', 'octopuses'],
  ['focus', 'foci', 'focused', 'focusing'],
  ['cherub', 'cherubim'],
  ['alumnus', 'alumni'],
  ['brother', 'brethren'],
  ['seraph', 'seraphim'],
  ['passerby', 'passersby'],
  ['man-at-arms', 'men-at-arms'],
  ['aide-de-camp', 'aides-de-camp'],
];
const collectVocab = texts => collectRowVocab(texts.map(display => ({ display })));
const vocab = collectVocab(GROUPS.flat());

for (const group of GROUPS) {
  test(`one family key for: ${group.join(' / ')}`, () => {
    const keys = new Set(group.map(e => familyKey(e, vocab)));
    assert.equal(keys.size, 1, `expected one key, got: ${[...keys].join(', ')}`);
  });
}

test('ambiguous plurals reduce to the noun, not the homographic verb', () => {
  const v = collectVocab(['leaf', 'leaves', 'basis', 'bases']);
  assert.equal(familyKey('leaves', v), 'leaf');
  assert.equal(familyKey('bases', v), 'basis');
});

test('a plural keys with a singular that reduces again', () => {
  const v = collectVocab(['warn', 'warning', 'warnings', 'shoot', 'shot', 'shots', 'epilepsy warning', 'epilepsy warnings']);
  assert.equal(familyKey('warnings', v), 'warn');
  assert.equal(familyKey('epilepsy warnings', v), familyKey('epilepsy warning', v));
  assert.equal(familyKey('shots', v), familyKey('shot', v));
});

test('only one plural S comes off, and nothing but a plural reduces twice', () => {
  const v = collectVocab(['brass', 'brasses', 'bras', 'bra', 'diva', 'dive', 'diving']);
  assert.equal(familyKey('brasses', v), 'brass');
  assert.equal(familyKey('brass', v), 'brass');
  assert.equal(familyKey('bras', v), 'bra');
  assert.equal(familyKey('diving', v), 'dive');
});

test('suppletive plurals group via the curated overrides', () => {
  const v = collectVocab(['person', 'people', 'woman', 'women', 'die', 'dice']);
  assert.equal(familyKey('people', v), familyKey('person', v));
  assert.equal(familyKey('women', v), familyKey('woman', v));
  assert.equal(familyKey('dice', v), familyKey('die', v));
});

test('adjective degree forms stay distinct (no adj/adv exceptions shipped)', () => {
  const v = collectVocab(['good', 'better', 'best', 'dry', 'drier', 'driest']);
  assert.notEqual(familyKey('better', v), familyKey('good', v));
  assert.notEqual(familyKey('drier', v), familyKey('dry', v));
});

test('derivation is not collapsed (red / redness / redden stay distinct)', () => {
  const v = collectVocab(['red', 'redness', 'redden']);
  const keys = new Set(['red', 'redness', 'redden'].map(e => familyKey(e, v)));
  assert.equal(keys.size, 3);
});

test('leading articles strip; internal articles stay', () => {
  const v = collectVocab(['best', 'the best', 'have a go at', 'had a go at']);
  assert.equal(familyKey('the best', v), familyKey('best', v));
  assert.equal(familyKey('had a go at', v), familyKey('have a go at', v));
  assert.equal(familyKey('have a go at', v), 'haveagoat');
});

test('a phrase and its run-together spelling share a family', () => {
  const v = collectVocab(['account', 'accounts', 'payable', 'accountpayable']);
  assert.equal(familyKey('accounts payable', v), familyKey('accountpayable', v));
});

test('a lone article keeps itself as its family key', () => {
  assert.equal(familyKey('a', collectVocab(['a'])), 'a');
});

test('a bare two-letter auxiliary keeps its base against the homographic +e word', () => {
  const v = collectVocab(['be', 'being', 'bee', 'bees', 'do', 'doing', 'doe', 'does']);
  assert.equal(familyKey('being', v), 'be');
  assert.equal(familyKey('doing', v), 'do');
  assert.notEqual(familyKey('being', v), familyKey('bee', v));
  assert.notEqual(familyKey('doing', v), familyKey('doe', v));
});

test('a contraction does not reduce through the word its apostrophe-strip spells', () => {
  const v = collectVocab(["we're", 'were', 'be', "i's", 'is', 'wizard']);
  assert.equal(familyKey("We're Off to See the Wizard", v), 'wereofftoseethewizard');
  assert.equal(familyKey("i's", v), 'is');
});

test('a trailing possessive apostrophe still reduces (the word itself is intact)', () => {
  const v = collectVocab(['wife', 'wives', 'tale', 'tales']);
  assert.equal(familyKey("old wives' tale", v), 'oldwifetale');
});

test('accents fold into the key (café groups with cafe)', () => {
  const v = collectVocab(['cafe', 'cafes']);
  assert.equal(familyKey('café', v), familyKey('cafe', v));
});

test('an irreducible word keys to itself, not an over-stripped fragment', () => {
  const v = collectVocab(['news', 'bus', 'red']);
  assert.equal(familyKey('bus', v), 'bus');
  assert.equal(familyKey('red', v), 'red');
});

test('a spurious longer stem in the list does not split a common base off its inflections', () => {
  const v = collectVocab(['call', 'calls', 'called', 'calling', 'calle']);
  const keys = new Set(['call', 'calls', 'called', 'calling'].map(e => familyKey(e, v)));
  assert.equal(keys.size, 1, `expected one key, got: ${[...keys].join(', ')}`);
  assert.equal(familyKey('called', v), 'call');
  assert.notEqual(familyKey('calle', v), familyKey('call', v));
});

test('a silent-e verb keeps its -e base even when the consonant stem is in the list', () => {
  const v = collectVocab(['hope', 'hopes', 'hoped', 'hoping', 'hop', 'hops']);
  const keys = new Set(['hope', 'hopes', 'hoped', 'hoping'].map(e => familyKey(e, v)));
  assert.equal(keys.size, 1, `expected one key, got: ${[...keys].join(', ')}`);
  assert.equal(familyKey('hoped', v), 'hope');
});

test('with no common candidate, reduction falls back to the longest in-vocab stem', () => {
  const v = collectVocab(['zorf', 'zorfs', 'zorfed', 'zorfing']);
  const keys = new Set(['zorf', 'zorfs', 'zorfed', 'zorfing'].map(e => familyKey(e, v)));
  assert.equal(keys.size, 1, `expected one key, got: ${[...keys].join(', ')}`);
  assert.equal(familyKey('zorfed', v), 'zorf');
});

test('a lowercase base outranks a longer one the list only capitalizes', () => {
  const v = collectVocab(['goad', 'goads', 'goaded', 'goading', 'Goade']);
  const keys = new Set(['goad', 'goads', 'goaded', 'goading'].map(e => familyKey(e, v)));
  assert.equal(keys.size, 1, `expected one key, got: ${[...keys].join(', ')}`);
  assert.equal(familyKey('goaded', v), 'goad');
  assert.notEqual(familyKey('Goade', v), 'goad');
});

test('a capitalized-only base still anchors a word with no lowercase rival', () => {
  const v = collectVocab(['Beethoven', 'beethovens', 'Capone', 'Capones']);
  assert.equal(familyKey('beethovens', v), 'beethoven');
  assert.equal(familyKey('Capones', v), 'capone');
});

test('a typed word absent from the list takes its case from the typing', () => {
  const v = collectVocab(['goad', 'Goade']);
  assert.equal(familyKey('goaded', v), 'goad');
});

test('a common word never reduces to a junk fragment of itself', () => {
  const v = collectVocab(['nothing', 'Noth', 'bus', 'BU', 'speed', 'Spee', 'spe', 'bring', 'Br', 'bre', 'naked', 'nak']);
  for (const w of ['nothing', 'bus', 'speed', 'bring', 'naked']) assert.equal(familyKey(w, v), w);
});

test('a common word still reduces to an uncommon dictionary base', () => {
  const v = collectVocab(['depress', 'depressing', 'invert', 'inverted', 'recur', 'recurring']);
  assert.equal(familyKey('depressing', v), 'depress');
  assert.equal(familyKey('inverted', v), 'invert');
  assert.equal(familyKey('recurring', v), 'recur');
});

test('a non-inflection whose false base is a real word keys to itself', () => {
  const v = collectVocab(['upstairs', 'upstair', 'pudding', 'pud', 'species', 'specie']);
  for (const w of ['upstairs', 'pudding', 'species']) assert.equal(familyKey(w, v), w);
});

// ─── Inflection generation (Related-entries widening) ──────────────────────────

const PAIRS = SPELLINGS.trim().split('\n').map(line => line.split(' '));

test('every listed spelling shares the family of its main spelling, inflections included', () => {
  for (const [other, main] of PAIRS) {
    if (other.endsWith('lyse')) continue;   // `analyses` belongs to `analysis`
    for (const [a, b] of [[other, main], [`${other}s`, `${main}s`]]) {
      const v = collectVocab([other, main, a, b]);
      assert.equal(familyKey(a, v), familyKey(b, v), `${a} / ${b}`);
    }
  }
});

test('a spelling joins its family through whichever forms the list has', () => {
  const pairs = [['colours', 'colors'], ['manoeuvring', 'maneuvering'], ['ploughed', 'plowed'], ['centred', 'centered'],
    ['synthesises', 'synthesizes'], ['travelled', 'traveled'], ['colour-coded', 'color-coded'], ['true colours', 'true colors'],
    ['exorcising', 'exorcizing'], ['anonymisation', 'anonymization'], ['colourfulness', 'colorfulness'], ['agonisingly', 'agonizingly']];
  for (const [a, b] of pairs) assert.equal(familyKey(a, collectVocab([a, b])), familyKey(b, collectVocab([a, b])), `${a} / ${b}`);
  const v = collectVocab(['colours', 'color']);
  assert.equal(familyKey('colours', v), 'color');
});

test('spellings WordNet lacks join when the list has both', () => {
  const pairs = [['practise', 'practice'], ['barbeque', 'barbecue'], ['jelly doughnuts', 'jelly donuts'], ['omelettes', 'omelets'], ['enquiring', 'inquiring'],
    ['jewellery', 'jewelry'], ['whiskeys', 'whiskys'], ['frequentflyer', 'frequentflier'], ['child-centred', 'child-centered'], ["'til dawn", 'till dawn'], ['microfibre', 'microfiber'], ['harbourmasters', 'harbormasters'],
    ['vapouriser', 'vaporizer'], ['pharmacopoeia', 'pharmacopeia'], ['Judaean Desert', 'Judean Desert'], ['snorkellers', 'snorkelers'],
    ['noise-cancelling', 'noise-canceling'], ['truecolours', 'truecolors'], ['monologues', 'monologs'],
    ['occupationlicence', 'occupationlicense'], ['nationaltheatre', 'nationaltheater'], ['leafyvegetable', 'leafy vegetable'], ['doublebarrelledshotgun', 'doublebarreledshotgun'], ['colourisation', 'colorization']];
  for (const [a, b] of pairs) {
    const v = collectVocab([a, b, 'snorkel', 'cancel', 'canceling']);
    assert.equal(familyKey(a, v), familyKey(b, v), `${a} / ${b}`);
  }
  const spaced = collectVocab(['departmentofdefence', 'department of defense']);
  assert.equal(familyKey('departmentofdefence', spaced), familyKey('department of defense', spaced));
});

test('words that only look like respellings stay apart', () => {
  for (const [a, b] of [['four', 'for'], ['shoe', 'she'], ['wises', 'wizes'], ['matt', 'mat'], ['hour', 'hor'],
    ['mourning', 'morning'], ['shoed', 'shed'], ['filler', 'filer'], ['stalling', 'staling'], ['creates', 'cerates'],
    ['tiling', 'tilling'], ['commandoes', 'commandes'], ['brailling', 'brailing'],
    ['chilling', 'chiling'], ['sack', 'sac'], ['pallet', 'palette'], ['toilet', 'toilette']]) {
    const v = collectVocab([a, b, 'fill', 'stall', 'till', 'braille', 'brail']);
    assert.notEqual(familyKey(a, v), familyKey(b, v), `${a} / ${b}`);
  }
  const v = collectVocab(['analyses', 'analysis', 'analyze', 'aesthetic', 'esthetic']);
  assert.equal(familyKey('analyses', v), 'analysis');
  assert.equal(familyKey('esthetic', v), 'aesthetic');
});

test('relatives cross spellings and spacing', () => {
  assert.ok(generateRelativeNorms('colour film').has('colorfilm'));
  assert.ok(generateRelativeNorms('color film').has('colourfilm'));
});

test('inflectForms expands a regular paradigm both ways', () => {
  const bills = new Set(inflectForms('bills'));
  for (const f of ['bill', 'bills', 'billed', 'billing']) assert.ok(bills.has(f), `missing ${f}`);
  const bill = new Set(inflectForms('bill'));
  for (const f of ['bills', 'billed', 'billing']) assert.ok(bill.has(f), `missing ${f}`);
});

test('inflectForms carries an irregular through its whole paradigm', () => {
  const took = new Set(inflectForms('took'));
  for (const f of ['take', 'takes', 'taking', 'took']) assert.ok(took.has(f), `missing ${f}`);
});

test('inflectForms handles consonant-y plurals', () => {
  assert.ok(new Set(inflectForms('party')).has('parties'));
  assert.ok(new Set(inflectForms('parties')).has('party'));
});

test('inflectForms doubles a final consonant in both directions', () => {
  for (const w of ['chip', 'chips', 'chipped', 'chipping']) {
    const forms = new Set(inflectForms(w));
    for (const f of ['chip', 'chips', 'chipped', 'chipping']) assert.ok(forms.has(f), `${w}: missing ${f}`);
  }
  assert.ok(new Set(inflectForms('up')).has('upped'));
});

test('inflectForms never doubles a stem that may have shed a silent e', () => {
  assert.ok(!new Set(inflectForms('waged')).has('wagging'));
  assert.ok(!new Set(inflectForms('poling')).has('polled'));
  assert.ok(!new Set(inflectForms('lobes')).has('lobbing'));
  assert.ok(!new Set(inflectForms('it')).has('itting'));
});

test('generateRelativeNorms bridges spacing: a phrase and its glued spelling generate each other', () => {
  assert.ok(generateRelativeNorms('electric bill').has('electricbills'));
  assert.ok(generateRelativeNorms('electricbills').has('electricbill'));
});

test('generateRelativeNorms reaches a tail inflection buried in a glued entry', () => {
  assert.ok(generateRelativeNorms('notarizedstatement').has('notarizedstatements'));
  assert.ok(generateRelativeNorms('notarized statements').has('notarizedstatement'));
});

test('generateRelativeNorms inflects an irregular verb across a phrase', () => {
  assert.ok(generateRelativeNorms('took out of context').has('takeoutofcontext'));
});

test('generateRelativeNorms varies at most two words by default', () => {
  const s = generateRelativeNorms('cat dog bird');   // each pluralizes independently
  assert.ok(s.has('catsdogbird'), 'one-word change present');
  assert.ok(s.has('catsdogsbird'), 'two-word change present');
  assert.ok(!s.has('catsdogsbirds'), 'three-word change must be excluded');
  assert.ok(generateRelativeNorms('cat dog bird', { maxChanged: 3 }).has('catsdogsbirds'));
});

test('generateRelativeNorms drops the query itself and respects the cap', () => {
  assert.ok(!generateRelativeNorms('electric bill').has('electricbill'), 'self excluded');
  assert.ok(generateRelativeNorms('a b c d e f g h', { cap: 100 }).size <= 100);
});

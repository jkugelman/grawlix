import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { cmuBase, parseCmuDict, setCmuDict } from '../../site/src/engine/cmu-dict.js';
import { soundsOf, stressedSoundsOf } from '../../site/src/engine/phonetics.js';
import * as keys from '../../site/src/engine/rhyme-keys.js';
import { itemsOf, lastWordAloud, readAloud } from '../../site/src/engine/phone-reading.js';

const { syllabify, rhymeSoundsOf } = keys;
const rhymingPart = (pron, mode) => keys.rhymingPart(pron.split(' '), mode);
const rhymingPartsOf = (text, mode, spacing = null) => keys.rhymingPartsOf(readAloud(text, spacing, rhymeSoundsOf), mode);
const lastWordKey = text => keys.lastWordKey(readAloud(text, null, rhymeSoundsOf));

test('rhymingPart returns from the last stressed vowel to the end, stress stripped and weak vowels reduced', () => {
  assert.equal(rhymingPart('K AE1 T'), 'AE T');
  assert.equal(rhymingPart('B AH0 N AE1 N AH0'), 'AE N AX');
});

test('rhymingPart normalizes stress so secondary rhymes with primary', () => {
  assert.equal(rhymingPart('D AY1 N AH0 M AY2 T'), 'AY T');  // dynamite's secondary -mite
  assert.equal(rhymingPart('K AY1 T'), 'AY T');              // …rhymes with kite's primary
});

test('rhymingPart with no stressed vowel falls back to the whole pronunciation', () => {
  assert.equal(rhymingPart('DH AH0'), 'DH AX');
});

test('rhymingPart loose counts secondary stress, strict only primary', () => {
  assert.equal(rhymingPart('K AH1 M B ER0 B AE2 CH', 'loose'), 'AE CH');              // ~ match
  assert.equal(rhymingPart('K AH1 M B ER0 B AE2 CH', 'strict'), 'AH M B ER B AE CH'); // not ~ match
  assert.equal(rhymingPart('M AE1 CH', 'strict'), 'AE CH');
});

test('parseCmuDict parses entries + alternates, skips comments, strips (N)', () => {
  const map = parseCmuDict([
    ';;; a header comment',
    'cat K AE1 T',
    'read R EH1 D',
    'read(2) R IY1 D',
    'wonky W AA1 NG K IY0 # slang',
  ].join('\n'));
  assert.equal(map.get('CAT'), 'K AE1 T');
  assert.equal(map.get('READ'), 'R EH1 D|R IY1 D');
  assert.equal(map.get('WONKY'), 'W AA1 NG K IY0');
});

test('lastWordKey is the last word’s letters, initials run together', () => {
  setCmuDict({ AGATHA: ['AE1 G AH0 TH AH0'], CAT: ['K AE1 T'], ROLL: ['R OW1 L'], OR: ['AO1 R'] });
  assert.equal(lastWordKey('Aunt Agatha'), 'agatha');
  assert.equal(lastWordKey('AGATHA'), 'agatha');
  assert.equal(lastWordKey('scaredy-cat'), 'cat');
  assert.equal(lastWordKey('rock \u2013 roll'), 'roll');
  assert.equal(lastWordKey('either/or'), 'or');
  assert.equal(lastWordKey("rock 'n' roll"), 'roll');
  assert.equal(lastWordKey('Made in the U.S.A.'), 'usa');
});

test('rhymingPartsOf collects every pronunciation’s part and bridges the last word', () => {
  setCmuDict({ LIVES: ['L AY1 V Z', 'L IH1 V Z'], OUT: ['AW1 T'] });
  assert.deepEqual(rhymingPartsOf('lives').sort(), ['AY V Z', 'IH V Z']);
  assert.deepEqual(rhymingPartsOf('space out'), ['AW T']);  // last word of the phrase
  assert.deepEqual(rhymingPartsOf('x-ray'), []);             // last word RAY not in dict
});

test('syllabify splits one word by Maximal Onset', () => {
  assert.deepEqual(
    syllabify('M AE1 N D AH0 L IH2 N'.split(' ')).map(s => [s.onset.join(' '), s.nucleus, s.coda.join(' ')]),
    [['M', 'AE1', 'N'], ['D', 'AH0', ''], ['L', 'IH2', 'N']]);
  // D R is a legal onset, so Andrew is AN-drew and only the N closes the first syllable
  assert.deepEqual(syllabify('AE1 N D R UW2'.split(' ')).map(s => s.coda.join(' ')), ['N', '']);
  assert.deepEqual(syllabify(['SH', 'SH']), []);
});

test('whole mode keys every syllable and never syllabifies across a word boundary', () => {
  setCmuDict({
    ANNE: ['AE1 N'], BOLEYN: ['B OW0 L IH1 N'], MANDOLIN: ['M AE1 N D AH0 L IH2 N'],
    MANDOLINE: ['M AE1 N D AH0 L IY2 N'],
    CODE: ['K OW1 D'], PAGE: ['P EY1 JH'], ROAD: ['R OW1 D'], RAGE: ['R EY1 JH'],
  });
  assert.deepEqual(rhymingPartsOf('anne boleyn', 'whole'), ['AE N | AX | IH N']);
  assert.deepEqual(rhymingPartsOf('mandolin', 'whole'), ['AE N | AX | IH N']);
  assert.deepEqual(rhymingPartsOf('mandoline', 'whole'), ['AE N | AX | IY N']);
  // Spanning the boundary would hand ROAD's D to RAGE and lose the OW D
  assert.deepEqual(rhymingPartsOf('road rage', 'whole'), ['OW D | EY JH']);
  assert.deepEqual(rhymingPartsOf('code page', 'whole'), ['OW D | EY JH']);
});

// English has no /ˈbɛ.rəst/: a stressed checked vowel cannot end a syllable, so the
// R closes it. Hand the R forward and it leaves the key entirely — which collapsed
// every C-EH-C-schwa-S-T word onto one key, rhyming BAREST with CHEMIST and DENTIST.
test('a stressed checked vowel keeps the next consonant as its coda', () => {
  setCmuDict({
    BAREST: ['B EH1 R AH0 S T'], FAIREST: ['F EH1 R IH0 S T'], RAREST: ['R EH1 R AH0 S T'],
    CHEMIST: ['K EH1 M IH0 S T'], WETTEST: ['W EH1 T AH0 S T'], DENTIST: ['D EH1 N IH0 S T'],
  });
  assert.deepEqual(rhymingPartsOf('barest', 'whole'), ['EH R | AX S T']);
  assert.deepEqual(rhymingPartsOf('fairest', 'whole'), ['EH R | AX S T']);
  assert.deepEqual(rhymingPartsOf('rarest', 'whole'), ['EH R | AX S T']);
  assert.deepEqual(rhymingPartsOf('chemist', 'whole'), ['EH M | AX S T']);
  assert.deepEqual(rhymingPartsOf('wettest', 'whole'), ['EH D | AX S T']);
  assert.deepEqual(rhymingPartsOf('dentist', 'whole'), ['EH N | AX S T']);
});

// The constraint is on checked vowels only — a tense one may end a syllable (SEE,
// TOO), so SCOO-by hands its B forward and still meets LU-cy.
test('a tense stressed vowel still hands its consonant to the next onset', () => {
  setCmuDict({
    SCOOBY: ['S K UW1 B IY0'], DOO: ['D UW1'], LUCY: ['L UW1 S IY0'], LIU: ['L Y UW1'],
  });
  assert.deepEqual(rhymingPartsOf('scooby doo', 'whole'), ['UW | IY | UW']);
  assert.deepEqual(rhymingPartsOf('lucy liu', 'whole'), ['UW | IY | UW']);
});

test('whole mode holds a doubled consonant once, keeping both readings', () => {
  setCmuDict({
    TIME: ['T AY1 M'], MACHINE: ['M AH0 SH IY1 N'], LIMA: ['L AY1 M AH0'], BEAN: ['B IY1 N'],
  });
  assert.deepEqual(rhymingPartsOf('time machine', 'whole'), ['AY M | AX | IY N', 'AY | AX | IY N']);
  assert.deepEqual(rhymingPartsOf('lima bean', 'whole'), ['AY | AX | IY N']);
});

test('the cot–caught pair folds together, in every mode', () => {
  setCmuDict({
    ON: ['AA1 N', 'AO1 N'], AUX: ['OW1'], GONE: ['G AO1 N'], PRO: ['P R OW1'],
    DON: ['D AA1 N'], HO: ['HH OW1'], COT: ['K AA1 T'], CAUGHT: ['K AO1 T'],
  });
  assert.deepEqual(rhymingPartsOf('gone pro', 'whole'), ['AA N | OW']);
  assert.deepEqual(rhymingPartsOf('don ho', 'whole'), ['AA N | OW']);
  assert.deepEqual(rhymingPartsOf('on aux', 'whole'), ['AA N | OW']);
  assert.deepEqual(rhymingPartsOf('cot', 'loose'), ['AA T']);
  assert.deepEqual(rhymingPartsOf('caught', 'loose'), ['AA T']);
});

test('a supplement entry replaces CMU\'s whole list, and adds words CMU lacks', () => {
  setCmuDict(
    { SCARECROW: ['S K AE1 R K R OW2'], SCARE: ['S K EH1 R'] },
    { SCARECROW: ['S K EH1 R K R OW2'], ZORP: ['Z AO1 R P'] },
  );
  assert.deepEqual(rhymingPartsOf('scarecrow', 'whole'), ['EH R | OW']);
  assert.deepEqual(rhymingPartsOf('zorp'), ['AO R P']);
  assert.deepEqual(rhymingPartsOf('scare'), ['EH R']);
});

test('the cot–caught fold stops before R', () => {
  setCmuDict({
    CARD: ['K AA1 R D'], CORD: ['K AO1 R D'], SAW: ['S AO1'], SPA: ['S P AA1'],
    SORE: ['S AO1 R'], RED: ['R EH1 D'], ED: ['EH1 D'],
  });
  assert.deepEqual(rhymingPartsOf('card', 'whole'), ['AA R D']);
  assert.deepEqual(rhymingPartsOf('cord', 'whole'), ['AO R D']);
  assert.deepEqual(rhymingPartsOf('saw', 'whole'), ['AA']);
  assert.deepEqual(rhymingPartsOf('spa', 'whole'), ['AA']);
  // Only an R the vowel's own syllable closes on: SAW RED folds, SORE ED does not.
  assert.deepEqual(rhymingPartsOf('saw red', 'whole'), ['AA | EH D']);
  assert.deepEqual(rhymingPartsOf('sore ed', 'whole'), ['AO R | EH D']);
});

test('before R, IY folds into IH and UW into UH', () => {
  setCmuDict({
    HERE: ['HH IY1 R'], NEAR: ['N IH1 R'], POOR: ['P UW1 R'], TOUR: ['T UH1 R'],
    BEAN: ['B IY1 N'], BIN: ['B IH1 N'],
  });
  assert.deepEqual(rhymingPartsOf('here'), ['IH R']);
  assert.deepEqual(rhymingPartsOf('near'), ['IH R']);
  assert.deepEqual(rhymingPartsOf('poor'), ['UH R']);
  assert.deepEqual(rhymingPartsOf('tour'), ['UH R']);
  assert.deepEqual(rhymingPartsOf('bean'), ['IY N']);
  assert.deepEqual(rhymingPartsOf('bin'), ['IH N']);
});

test('before an R that closes the syllable, EY folds into EH', () => {
  setCmuDict({
    SHARE: ['SH EH1 R'], PLOWSHARE: ['P L AW1 SH EY2 R'], PLOWSHARES: ['P L AW1 SH EY2 R Z'],
    PAYROLL: ['P EY1 R OW2 L'],
  });
  assert.deepEqual(rhymingPartsOf('share'), ['EH R']);
  assert.deepEqual(rhymingPartsOf('plowshare'), ['EH R']);
  assert.deepEqual(rhymingPartsOf('plowshares'), ['EH R Z']);
  assert.deepEqual(rhymingPartsOf('plowshare', 'whole'), ['AW | EH R']);
  assert.deepEqual(rhymingPartsOf('payroll', 'strict'), ['EY R OW L']);
  assert.deepEqual(rhymingPartsOf('payroll', 'whole'), ['EY | OW L']);
});

test('after AY and AW, an unstressed ER folds into R', () => {
  setCmuDict({
    TIRE: ['T AY1 ER0'], SPIRE: ['S P AY1 R'], TOWER: ['T AW1 ER0'], SOUR: ['S AW1 R'],
    PLAYER: ['P L EY1 ER0'], HAIR: ['HH EH1 R'],
  });
  assert.deepEqual(rhymingPartsOf('tire'), ['AY R']);
  assert.deepEqual(rhymingPartsOf('spire'), ['AY R']);
  assert.deepEqual(rhymingPartsOf('tower'), ['AW R']);
  assert.deepEqual(rhymingPartsOf('sour'), ['AW R']);
  assert.deepEqual(rhymingPartsOf('tire', 'whole'), rhymingPartsOf('spire', 'whole'));
  assert.deepEqual(rhymingPartsOf('player'), ['EY ER']);
});

test('a flapped T rhymes as D, but not before a syllabic N', () => {
  setCmuDict({
    BETTER: ['B EH1 T ER0'], SHREDDER: ['SH R EH1 D ER0'], BURTON: ['B ER1 T AH0 N'], BURDEN: ['B ER1 D AH0 N'],
  });
  assert.deepEqual(rhymingPartsOf('better'), rhymingPartsOf('shredder'));
  assert.deepEqual(rhymingPartsOf('better', 'whole'), rhymingPartsOf('shredder', 'whole'));
  assert.notDeepEqual(rhymingPartsOf('burton'), rhymingPartsOf('burden'));
});

test('last-word rhymes reduce weak unstressed vowels, but not OW', () => {
  setCmuDict({
    POCKET: ['P AA1 K AH0 T'], CROCKETT: ['K R AA1 K IH0 T'], BELLOW: ['B EH1 L OW0'], BELLA: ['B EH1 L AH0'],
  });
  assert.deepEqual(rhymingPartsOf('pocket'), rhymingPartsOf('crockett'));
  assert.deepEqual(rhymingPartsOf('pocket', 'strict'), rhymingPartsOf('crockett', 'strict'));
  assert.notDeepEqual(rhymingPartsOf('bellow'), rhymingPartsOf('bella'));
});

test('whole mode needs every word, where the last-word modes need only the tail', () => {
  setCmuDict({ BEAN: ['B IY1 N'] });
  assert.deepEqual(rhymingPartsOf('lima bean', 'whole'), []);
  assert.deepEqual(rhymingPartsOf('lima bean', 'loose'), ['IY N']);
});

test('an inflection CMU lacks is read as its longest known stem plus the ending’s sound', () => {
  setCmuDict({
    FROG: ['F R AA1 G'], DIME: ['D AY1 M'], DIM: ['D IH1 M'], KISS: ['K IH1 S'], BAT: ['B AE1 T'],
    DISS: ['D IH1 S'], CAP: ['K AE1 P'], BAMBOOZLE: ['B AE0 M B UW1 Z AH0 L'],
  });
  const said = word => soundsOf(word)?.[0].phones.join(' ');
  assert.equal(said('frogged'), 'F R AA G D');
  assert.equal(said('dimed'), 'D AY M D');
  assert.equal(said('kissed'), 'K IH S T');
  assert.equal(said('batted'), 'B AE T IH D');
  assert.equal(said('disses'), 'D IH S IH Z');
  assert.equal(said('caps'), 'K AE P S');
  assert.equal(said('frogs'), 'F R AA G Z');
  assert.equal(said('bamboozling'), 'B AE M B UW Z AH L IH NG');
  assert.equal(soundsOf('frogz'), null);
  assert.equal(stressedSoundsOf('frogged'), null);
});

const CONTRACTIONS = [
  'is IH1 Z', "i's AY1 Z", 'it IH1 T', 'well W EH1 L', "we'll W IY1 L", "don't D OW1 N T", "who'd HH UW1 D",
  "dogs D AO1 G Z", "dogs' D AA1 G Z", "'n AH0 N", 'n EH1 N', 'em EH1 M', "'em AH0 M", 'im IH1 M', "i'm AY1 M", 'ill IH1 L', "i'll AY1 L",
  'be B IY1', 'an AE1 N', 'ok OW2 K EY1', 'rock R AA1 K', 'roll R OW1 L',
].join('\n');
const phonesOf = word => soundsOf(word)?.map(s => s.phones.join(' '));

test('a contraction and the plain word with its letters keep their own readings', () => {
  setCmuDict(parseCmuDict(CONTRACTIONS));
  assert.deepEqual(phonesOf('well'), ['W EH L']);
  assert.deepEqual(phonesOf("we'll"), ['W IY L']);
  assert.deepEqual(phonesOf('We’ll'), ['W IY L']);
  assert.deepEqual(rhymingPartsOf('is'), ['IH Z']);
  assert.deepEqual(rhymingPartsOf("dot the i's"), ['AY Z']);
  assert.deepEqual(rhymingPartsOf("all is we'll", 'whole'), []);
  assert.deepEqual(rhymingPartsOf("it is", 'whole'), ['IH T | IH Z']);
});

test('a contraction no plain word matches is found with or without its apostrophe', () => {
  setCmuDict(parseCmuDict(CONTRACTIONS));
  for (const word of ["don't", 'dont', 'DONT', 'don’t']) assert.deepEqual(phonesOf(word), ['D OW N T'], word);
  assert.deepEqual(phonesOf("dogs'"), ['D AO G Z']);
});

test('quotes around a word don’t hide it', () => {
  setCmuDict(parseCmuDict(CONTRACTIONS));
  assert.deepEqual(phonesOf("'well'"), ['W EH L']);
  assert.deepEqual(phonesOf("'n'"), ['AH N']);
  assert.deepEqual(phonesOf('n'), ['EH N']);
});

test('an accented word is read by its plain letters', () => {
  setCmuDict(parseCmuDict('cafe K AH0 F EY1\ncaf K AE1 F\njose HH OW2 Z EY1'));
  assert.deepEqual(phonesOf('café'), ['K AH F EY']);
  assert.deepEqual(rhymingPartsOf('Don José'), ['EY']);
  assert.equal(lastWordKey('café'), 'cafe');
});

test('an accented headword is read only for its own spelling', () => {
  setCmuDict(parseCmuDict('pate P EY1 T'), parseCmuDict('pâté P AA0 T EY1\nl’étât L EY0 T AA1'));
  assert.deepEqual(phonesOf('pate'), ['P EY T']);
  for (const word of ['pâté', 'PÂTÉ', "'pâté'", 'pâté'.normalize('NFD')]) assert.deepEqual(phonesOf(word), ['P AA T EY'], word);
  assert.deepEqual(phonesOf('paté'), ['P EY T']);
  assert.deepEqual(phonesOf('l\'étât'), ['L EY T AA']);
  assert.deepEqual(rhymingPartsOf('liver pâté'), ['EY']);
  assert.deepEqual(itemsOf('Pâté', () => [], soundsOf).items[0].sounds[0].phones, ['P', 'AA', 'T', 'EY']);
});

test('THE is "thee" only before a vowel sound', () => {
  setCmuDict(parseCmuDict([
    'the DH AH0', 'the(2) DH IY0', 'apple AE1 P AH0 L', 'hour AW1 ER0', 'race R EY1 S',
    'unit Y UW1 N IH0 T', 'herb ER1 B', 'herb(2) HH ER1 B',
  ].join('\n')));
  const spoken = text => itemsOf(text, () => [], soundsOf).items[0].sounds.map(s => s.phones.at(-1));
  assert.deepEqual(spoken('the race'), ['AH']);
  assert.deepEqual(spoken('the unit'), ['AH']);
  assert.deepEqual(spoken('the apple'), ['AH', 'IY']);
  assert.deepEqual(spoken('the hour'), ['AH', 'IY']);
  assert.deepEqual(spoken('the herb'), ['AH', 'IY']);
  assert.deepEqual(spoken('the'), ['AH', 'IY']);
  assert.deepEqual(spoken('the zyzzyx'), ['AH', 'IY']);
  assert.deepEqual(rhymingPartsOf('the race', 'whole'), ['AX | EY S']);
  assert.equal(rhymingPartsOf('the apple', 'whole').length, 2);
});

test('a dictionary listing only "thee" still reads THE before a consonant', () => {
  setCmuDict({ THE: ['DH IY0'], RACE: ['R EY1 S'] });
  assert.deepEqual(rhymingPartsOf('the race', 'whole'), ['IY | EY S']);
});

test('run-together letters are read with the apostrophes they lost', () => {
  setCmuDict(parseCmuDict(CONTRACTIONS));
  const read = (...parts) => itemsOf(parts.join(''), () => [parts], soundsOf).items
    .map(it => it.sounds.map(s => s.phones.join(' ')).join(' / '));
  assert.deepEqual(read('im', 'ok'), ['AY M', 'OW K EY']);
  assert.deepEqual(read('rock', 'em'), ['R AA K', 'AH M']);
  assert.deepEqual(read('em', 'an'), ['EH M', 'AE N']);
  assert.deepEqual(read('it', 'is', 'well'), ['IH T', 'IH Z', 'W EH L']);
});

test('a split that comes back spelled out keeps its letters lined up', () => {
  setCmuDict(parseCmuDict(`${CONTRACTIONS}\ni AY1\nit's IH1 T S`));
  const read = (letters, ...parts) => itemsOf(letters, () => [parts], soundsOf).items
    .map(it => it && [it.letters, it.at[0], it.sounds[0].phones.join(' ')].join(' '));
  assert.deepEqual(read('anibe', 'an', 'I', 'be'), ['an 0 AE N', 'i 2 AY', 'be 3 B IY']);
  assert.deepEqual(read('itswell', "it's", 'well'), ['its 0 IH T S', 'well 3 W EH L']);
});

test('run-together words that could be contractions are read both ways, except at the end', () => {
  setCmuDict(parseCmuDict(CONTRACTIONS));
  const read = (...parts) => itemsOf(parts.join(''), () => [parts], soundsOf).items
    .map(it => it.sounds.map(s => s.phones.join(' ')).join(' / '));
  assert.deepEqual(read('ill', 'be'), ['AY L / IH L', 'B IY']);
  assert.deepEqual(read('it', 'ill', 'be'), ['IH T', 'AY L / IH L', 'B IY']);
  assert.deepEqual(read('an', 'ill'), ['AE N', 'IH L']);
  assert.deepEqual(read('well', 'be'), ['W IY L / W EH L', 'B IY']);
  assert.deepEqual(read('be', 'well'), ['B IY', 'W EH L']);
  assert.deepEqual(rhymingPartsOf('illbe', 'whole', { guess: () => ['ill', 'be'] }), ['AY L | IY', 'IH L | IY']);
});

test('CONSTRUCTOR reads as a word inside a run-together entry', () => {
  setCmuDict({ CONSTRUCTOR: ['K AH0 N S T R AH1 K T ER0'], SET: ['S EH1 T'] });
  assert.deepEqual(rhymingPartsOf('constructorset', 'loose', { guess: () => ['constructor', 'set'] }), ['EH T']);
});

test('initials are said as their names, and a short initialism CMU lacks is spelled out', () => {
  setCmuDict({ A: ['AH0', 'EY1'], LA: ['L AA1'], SPA: ['S P AA1'], NASA: ['N AE1 S AH0'] });
  assert.deepEqual(rhymingPartsOf('spa in L.A.'), ['EY']);
  assert.deepEqual(rhymingPartsOf('HVAC'), ['IY']);
  assert.deepEqual(rhymingPartsOf('NASA'), ['AE S AX']);
  assert.deepEqual(rhymingPartsOf('hvac'), []);
});

test('an unknown word in a split hides only itself', () => {
  setCmuDict({ IN: ['IH1 N'], BOX: ['B AA1 K S'] });
  assert.deepEqual(rhymingPartsOf('zyzzain', 'loose', { guess: () => ['zyzza', 'in'] }), ['IH N']);
  assert.deepEqual(rhymingPartsOf('zyzzain', 'whole', { guess: () => ['zyzza', 'in'] }), []);
  assert.deepEqual(rhymingPartsOf('inzyzza', 'loose', { guess: () => ['in', 'zyzza'] }), []);
  assert.deepEqual(rhymingPartsOf('inbox', 'loose', { guess: () => ['in', 'box'] }), ['AA K S']);
});

test('reading only the last word rhymes as reading the whole entry does', () => {
  setCmuDict({ IN: ['IH1 N'], BOX: ['B AA1 K S'], CREW: ['K R UW1'], THE: ['DH AH0', 'DH IY0'], WELL: ['W EH1 L'], "WE'LL": ['W IY1 L'], A: ['AH0', 'EY1'] });
  const spacing = { guess: letters => ({ inthebox: ['in', 'the', 'box'], boxzyzz: ['box', 'zyzz'], zyzzbox: ['zyzz', 'box'], wellbox: ['well', 'box'], boxwell: ['box', 'well'], inrbox: ['in', 'r', 'box'] })[letters] ?? null };
  for (const text of ['in the box', 'inthebox', 'the inthebox', 'boxzyzz', 'zyzzbox', 'wellbox', 'boxwell', 'inrbox', 'J.Crew', 'the J.Crew', 'x.inthebox', 'box &', 'box -', 'in the', 'box!?', 'U.S.A.', 'zyzz', '']) {
    const whole = readAloud(text, spacing, rhymeSoundsOf), last = lastWordAloud(text, spacing, rhymeSoundsOf);
    for (const mode of ['loose', 'strict']) assert.deepEqual(keys.rhymingPartsOf(last, mode), keys.rhymingPartsOf(whole, mode), text);
    assert.equal(keys.lastWordKey(last), keys.lastWordKey(whole), text);
  }
});

test('what was read from a dictionary is freed when the dictionary is dropped', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc'), nextTask = () => new Promise(resolve => setImmediate(resolve));
  setCmuDict({ CAT: 'K AE1 T' });
  const read = new WeakRef(soundsOf('cat'));
  await nextTask();
  gc();
  assert.ok(read.deref());
  await nextTask();
  cmuBase.invalidate();
  gc();
  assert.equal(read.deref(), undefined);
});

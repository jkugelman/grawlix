'use strict';

// ─── Sample theme ─────────────────────────────────────────────────────────────
// Temporary: a made-up theme for ?sample, in storage of its own. Remove before merging.

import { idbClear, idbPut, openDB } from '../core/idb.js';
import { LS_PREFIX } from '../core/constants.js';
import { lsSave } from '../data/storage.js';
import { themeRowKey } from '../engine/theme-rows.js';
import { reloadThemes } from '../data/themes.js';
import { SCHEMA_VERSION } from '../data/migrations.js';

// entry | score | lists it's in | wordlist comment | thumbs | tags | clue
const ROWS = `
Atticus Finch|60|AB|Lawyer in "To Kill a Mockingbird"|5|end, name|He had a mockingbird on his mind
albatross|50|ABC||4|bird|
as the crow flies|60|AB|Idiom: in a straight line|2|middle|Without any detours
bald eagle|50|ABC||1|end|Bird that's not really bald
barnstorm|40|B|Verb, 1920s stunt flying|-1||
bird's-eye view|60|AB|Possessive, needs the apostrophe|1|revealer?|What this puzzle offers of its theme answers
booby prize|50|AC||1|start|
booby trap|50|ABC||2|start|Nasty surprise for a nesting seabird?
chicken out|50|ABC||1|start|Lose one's nerve, or leave the coop
clay pigeon|50|AB|Skeet shooting target|0|end|
cold turkey|60|ABC|Quitting abruptly; also a 1971 film|3|end, food|Way to quit, or a day-after-Thanksgiving lunch
crane operator|40|B||-1|start|
crowbar|50|ABC||0|start|
crow's feet|50|AB|Eye wrinkles, always plural|2|start|Lines that aren't on a scarecrow
cuckoo clock|50|ABC||1|start|
dovetail|40|ABC|Woodworking joint; also a verb|0||
duck soup|60|AB|1933 Marx Brothers film|3|food|Easy task, or a Marx Brothers classic
eagle scout|50|ABC||1|start|
early bird|50|ABC||-1||
eat crow|50|ABC||2|food|Swallow one's pride
egghead|40|AC|Slightly dated insult|0||
feather one's nest|40|B|ONE'S phrase, usually avoided|-1||Too close to the theme
fly a kite|50|ABC|Usually "go fly a kite"|1|end|Emulate Ben Franklin
free as a bird|60|AB|1977 Beatles song, released 1995|0|revealer?|How you'll feel once you finish this puzzle
goosebumps|60|ABC|R. L. Stine series; also the skin thing|3|start|What down might give a goose?
gooseneck lamp|40|B||0|start|
gullible|50|ABC||2|hidden|Like a seabird that believes anything?
hard to swallow|50|AB||3|end|Difficult to believe, like an uncooperative bird
hawkeye|50|ABC|Iowan, M*A*S*H role or Marvel hero|1|name|
Jack Sparrow|60|AB|Johnny Depp role in five films|3|name|Captain who's always in a flap
jailbird|40|ABC||-1||
kiwi fruit|40|ABC||0|food|
lame duck|50|ABC||1|end|Politician who waddles out of office?
larkspur|40|AC|Flower in the buttercup family|1|start|
legal eagle|50|AB|Rhyming slang for a sharp lawyer|2|end|Lawyer who really soars
nest egg|50|ABC||0||
night owl|50|ABC||1|end|
odd duck|50|AB||1|end|One with an unusual bill?
on a lark|50|ABC||2|end|Just for fun
ostrich egg|40|B||-1|food|
parrotfish|40|BC|Colorful reef dweller|0|start|
peacock blue|40|B||0||
penguin suit|50|AB|Slang for a tuxedo|2|start|Formal wear that waddles down the aisle
pigeonhole|50|ABC||1|start|
raven-haired|40|B|Hyphenated in most dictionaries|0||
ravenous|50|ABC||3|hidden|Like a bird that could eat a horse?
Robin Hood|60|ABC|Outlaw, 1973 Disney fox, 2018 flop|2|name|Bird who stole from the rich?
rubber chicken|50|AB||1|food|Dinner circuit fare, or a clown's prop
sitting duck|50|ABC||2|end|Easy target at the pond
snipe hunt|40|B|Prank on new campers|0|start|
spring chicken|50|AB||1|food|
stool pigeon|50|ABC|Old gangster slang|1|end|
swallowtail|40|BC|Butterfly|0||
swan dive|50|ABC||2|start|Graceful plunge into the lake
swan song|60|ABC|Final performance|3|start|Last number at the lake?
talk turkey|50|ABC|Get down to business|2|food|Discuss business, or gobble
turtledove|40|ABC||0|end|
ugly duckling|50|AB|Hans Christian Andersen tale, 1843|0||
wild goose chase|60|AB|Shakespeare coined it in "Romeo and Juliet"|3|middle|Futile pursuit
wingspan|50|ABC|Also a 2019 board game about birds|0||
`.trim().split('\n').map(line => {
  const [entry, score, lists, comment, stars, tags, clue] = line.split('|');
  return { atoms: [{ entry }], entry, score, lists, comment, stars: Number(stars), tags: tags ? tags.split(', ') : [], clue };
});

const MORE = {
  bookends: `
haven|1||Safe place
hazelhen|0||
heathen|2|funny|One who's outside the flock?
heaven|3||Where the birds are, in a way
headphone jack|0||
herringbone pattern|1|long|Zigzag on a tweed jacket
hexagon|0||
hidden|2||Like the bird in this puzzle's theme answers
high noon|0||
hoarsen|0||
hold your own|1|long|
home run|0||
hot kitchen|-1||
Hudson River Raven|0||
hyphen|3|funny|It might join two chicks`,
  headOffAndUmiaq: `
bowl, owl|2|not a bird|Dish that's hiding a hooter
brook, rook|1|not a bird|
crow, row|3|bird|Boast, or propel a boat
drake, rake|1|bird|Garden tool that quacks?
finch, inch|2|bird|Atticus who moves slowly?
grouse, rouse|2|bird|
lark, ark|3|bird|Two-by-two transport for a songbird
plover, lover|1|bird|
robin, Obin|0||
stern, tern|0|not a bird|
stilt, tilt|0||
swallow, wallow|3|bird|Roll in the mud after a gulp
swan, wan|-1|bird|
then, hen|0|not a bird|`,
  anagrams: `
condor, cordon|2|bird|
danger, gander, garden, ranged|3|bird|Look at a risky plot?
drake, raked|0||
egret, greet|2|bird|Say hello to a wader
heron, Rhone|1|bird|
kestrel, skelter|0||
kite, tike|0||
lark, Karl|1|bird|
owl, low|2|bird|
parrot, raptor|3|two birds|Bird that repeats as a bird of prey
pines, snipe, spine|1|bird|
raven, Verna|0||
stork, torsk|-1||
swallow, wallows|0||
teal, late, tale|2|bird|Tardy duck's story`,
};
const moreOf = key => MORE[key].trim().split('\n').map(line => {
  const [entries, stars, tags, clue] = line.split('|');
  return { entries: entries.split(', '), stars: Number(stars), tags: tags ? [tags] : [], clue };
});
const MORE_RATED = [
  ...moreOf('bookends').map(({ entries: [entry], ...kept }) => ({ atoms: [{ entry }], ...kept })),
  ...moreOf('headOffAndUmiaq').flatMap(({ entries: [bird, rest], ...kept }) => [
    { atoms: [{ entry: bird }, { entry: rest, glyph: '→' }], ...kept },
    { atoms: [{ entry: rest }, { entry: bird }], ...kept },
  ]),
  ...moreOf('anagrams').map(({ entries: [entry], ...kept }) => ({ atoms: [{ entry }], ...kept })),
];
const MORE_ENTRIES = [...new Set(Object.keys(MORE).flatMap(moreOf).flatMap(r => r.entries))];

const SAMPLE_COLUMNS = [{ id: 'col-where', name: 'Where' }, { id: 'col-kind', name: 'Kind' }, { id: 'col-bird', name: 'Bird' }, { id: 'clue', name: 'Clue' }];
const BIRDS = /finch|albatross|crow|eagle|booby|chicken|pigeon|turkey|crane|cuckoo|dove|duck|hawk|kiwi|lark|owl|ostrich|parrot|peacock|penguin|raven|robin|sparrow|snipe|swallow|swan|goose|gull|brook|drake|grouse|plover|stern|stilt|condor|egret|heron|kestrel|kite|teal/i;
const WHERE = ['start', 'middle', 'end', 'hidden'];
function cellsFor({ atoms, tags, clue }) {
  const cells = {
    'col-where': tags.find(t => WHERE.includes(t)), 'col-kind': tags.filter(t => !WHERE.includes(t)).join(', '),
    'col-bird': BIRDS.exec(atoms.map(a => a.entry).join(' '))?.[0].toLowerCase(), clue,
  };
  return Object.fromEntries(Object.entries(cells).filter(([, value]) => value));
}

const LISTS = [['A', 'Main list', '🦉'], ['B', 'Long phrases', '📏'], ['C', 'Everyday words', '☕']];

export async function seedSample() {
  const params = new URLSearchParams(location.search);
  params.delete('sample');
  params.delete('entry');
  for (const key of Object.keys(localStorage)) if (key.startsWith(LS_PREFIX)) localStorage.removeItem(key);
  const dark = localStorage.getItem('grawlix_darkMode');
  if (dark) lsSave('darkMode', dark);
  sessionStorage.removeItem(`${LS_PREFIX}openTheme`);

  await openDB();
  await idbClear();
  const meta = [];
  for (const [id, name, value] of LISTS) {
    const rows = ROWS.filter(r => r.lists.includes(id));
    await idbPut(`data_sample${id}`, rows.map(r => [r.entry, r.score, ...(r.comment && id === r.lists[0] ? [r.comment] : [])].join(';')).concat(id === 'C' ? MORE_ENTRIES.map((entry, i) => `${entry};${[50, 60, 40][i % 3]}`) : []).join('\n'));
    meta.push({ dbKey: `sample${id}`, name, icon: { type: 'emoji', value }, url: null, enabled: true, populated: true, lastUpdated: Date.now(), rescoreRules: [], originalFilename: `${name}.txt` });
  }
  const rated = [...new Map([...MORE_RATED, ...ROWS].filter(r => r.stars || r.tags.length || r.clue).map(r => [themeRowKey(r), r])).values()]
    .map(row => ({ atoms: row.atoms, stars: row.stars, cells: cellsFor(row) }));
  await idbPut('stars_sample', { rev: 'sample', rated, bare: {} });

  const theme = {
    id: 'sample', name: 'Bird watching', notes: 'Birds hiding in everyday phrases.\nTitle ideas: Winging It, For the Birds', query: params.toString(),
    hidden: { levels: [], chosen: true }, columns: SAMPLE_COLUMNS, hiddenCells: {}, starred: rated.filter(r => r.stars > 0).length, rev: 'sample',
  };
  lsSave('themes', JSON.stringify({ current: theme.id, last: theme.id, themes: [theme] }));
  lsSave('themesIntro', 'done');
  lsSave('meta', JSON.stringify(meta));
  lsSave('schemaVersion', String(SCHEMA_VERSION));
  reloadThemes();
}

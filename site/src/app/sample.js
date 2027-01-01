'use strict';

// ─── Sample theme ─────────────────────────────────────────────────────────────
// Temporary: a made-up theme for ?sample, in storage of its own. Remove before merging.

import { idbClear, idbPut, openDB } from '../core/idb.js';
import { LS_PREFIX } from '../core/constants.js';
import { lsSave } from '../data/storage.js';
import { themeRowKey } from '../engine/theme-rows.js';
import { reloadThemes } from '../data/themes.js';
import { SCHEMA_VERSION } from '../data/migrations.js';

const SAMPLE_COLUMNS = [{ id: 'col-where', name: 'Where' }, { id: 'col-kind', name: 'Kind' }, { id: 'col-bird', name: 'Bird' }, { id: 'clue', name: 'Clue' }];
const cellsFrom = values => Object.fromEntries(values.map((value, i) => [SAMPLE_COLUMNS[i].id, value]));

// entry | score | lists it's in | wordlist comment | thumbs | where | kind | bird | clue
const ROWS = `
Atticus Finch|60|AB|Lawyer in "To Kill a Mockingbird"|5|end|name|finch|He had a mockingbird on his mind
albatross|50|ABC||4|whole|bird|albatross|Weight around a mariner's neck
as the crow flies|60|AB|Idiom: in a straight line|2|middle|phrase|crow|Without any detours
bald eagle|50|ABC||1|end|bird|eagle|Bird that's not really bald
barnstorm|40|B|Verb, 1920s stunt flying|-1|none|verb|none|Tour the county fairs by biplane
bird's-eye view|60|AB|Possessive, needs the apostrophe|1|start|revealer?|any|What this puzzle offers of its theme answers
booby prize|50|AC||1|start|thing|booby|Reward for coming in last
booby trap|50|ABC||2|start|thing|booby|Nasty surprise for a nesting seabird?
chicken out|50|ABC||1|start|phrase|chicken|Lose one's nerve, or leave the coop
clay pigeon|50|AB|Skeet shooting target|0|end|thing|pigeon|Target that's launched to be shot
cold turkey|60|ABC|Quitting abruptly; also a 1971 film|3|end|food|turkey|Way to quit, or a day-after-Thanksgiving lunch
crane operator|40|B||-1|start|person|crane|One doing the heavy lifting on a building site
crowbar|50|ABC||0|start|thing|crow|Burglar's prying tool
crow's feet|50|AB|Eye wrinkles, always plural|2|start|body|crow|Lines that aren't on a scarecrow
cuckoo clock|50|ABC||1|start|thing|cuckoo|Swiss souvenir that sounds off hourly
dovetail|40|ABC|Woodworking joint; also a verb|0|start|verb|dove|Fit together neatly
duck soup|60|AB|1933 Marx Brothers film|3|start|food|duck|Easy task, or a Marx Brothers classic
eagle scout|50|ABC||1|start|person|eagle|One with a sashful of merit badges
early bird|50|ABC||-1|end|person|any|Worm getter, proverbially
eat crow|50|ABC||2|end|food|crow|Swallow one's pride
egghead|40|AC|Slightly dated insult|0|none|person|none|Brainy sort
feather one's nest|40|B|ONE'S phrase, usually avoided|-1|none|phrase|none|Too close to the theme
fly a kite|50|ABC|Usually "go fly a kite"|1|end|phrase|kite|Emulate Ben Franklin
free as a bird|60|AB|1977 Beatles song, released 1995|0|end|revealer?|any|How you'll feel once you finish this puzzle
goosebumps|60|ABC|R. L. Stine series; also the skin thing|3|start|body|goose|What down might give a goose?
gooseneck lamp|40|B||0|start|thing|goose|Desk light with a bendy stem
gullible|50|ABC||2|hidden|adjective|gull|Like a seabird that believes anything?
hard to swallow|50|AB||3|end|phrase|swallow|Difficult to believe, like an uncooperative bird
hawkeye|50|ABC|Iowan, M*A*S*H role or Marvel hero|1|start|name|hawk|Avenger with a quiver
Jack Sparrow|60|AB|Johnny Depp role in five films|3|end|name|sparrow|Captain who's always in a flap
jailbird|40|ABC||-1|end|person|any|One who's doing time
kiwi fruit|40|ABC||0|start|food|kiwi|Fuzzy brown snack that's green inside
lame duck|50|ABC||1|end|person|duck|Politician who waddles out of office?
larkspur|40|AC|Flower in the buttercup family|1|start|plant|lark|Tall blue garden flower
legal eagle|50|AB|Rhyming slang for a sharp lawyer|2|end|person|eagle|Lawyer who really soars
nest egg|50|ABC||0|none|thing|none|Retirement savings
night owl|50|ABC||1|end|person|owl|One who's up past midnight
odd duck|50|AB||1|end|person|duck|One with an unusual bill?
on a lark|50|ABC||2|end|phrase|lark|Just for fun
ostrich egg|40|B||-1|start|food|ostrich|It'd make an omelet for a dozen
parrotfish|40|BC|Colorful reef dweller|0|start|animal|parrot|Reef dweller with a beak
peacock blue|40|B||0|start|color|peacock|Showy shade close to teal
penguin suit|50|AB|Slang for a tuxedo|2|start|clothing|penguin|Formal wear that waddles down the aisle
pigeonhole|50|ABC||1|start|verb|pigeon|Put in a narrow category
raven-haired|40|B|Hyphenated in most dictionaries|0|start|adjective|raven|Having jet-black locks
ravenous|50|ABC||3|hidden|adjective|raven|Like a bird that could eat a horse?
Robin Hood|60|ABC|Outlaw, 1973 Disney fox, 2018 flop|2|start|name|robin|Bird who stole from the rich?
rubber chicken|50|AB||1|end|food|chicken|Dinner circuit fare, or a clown's prop
sitting duck|50|ABC||2|end|phrase|duck|Easy target at the pond
snipe hunt|40|B|Prank on new campers|0|start|thing|snipe|Wild chase for a camp newbie
spring chicken|50|AB||1|end|food|chicken|Youngster, in a phrase that's usually negative
stool pigeon|50|ABC|Old gangster slang|1|end|person|pigeon|One singing to the cops
swallowtail|40|BC|Butterfly|0|start|animal|swallow|Butterfly with forked wings
swan dive|50|ABC||2|start|thing|swan|Graceful plunge into the lake
swan song|60|ABC|Final performance|3|start|thing|swan|Last number at the lake?
talk turkey|50|ABC|Get down to business|2|end|food|turkey|Discuss business, or gobble
turtledove|40|ABC||0|end|bird|dove|One of a pair on the second day of Christmas
ugly duckling|50|AB|Hans Christian Andersen tale, 1843|0|end|phrase|duck|Late bloomer of a fairy tale
wild goose chase|60|AB|Shakespeare coined it in "Romeo and Juliet"|3|middle|phrase|goose|Futile pursuit
wingspan|50|ABC|Also a 2019 board game about birds|0|none|thing|none|Distance from tip to tip on a jet
`.trim().split('\n').map(line => {
  const [entry, score, lists, comment, stars, ...cells] = line.split('|');
  return { atoms: [{ entry }], entry, score, lists, comment, stars: Number(stars), cells: cellsFrom(cells) };
});

const MORE = {
  bookends: `
haven|1|ends|place|hen|Safe place
hazelhen|0|end|bird|hen|Plump grouse of European woods
heathen|2|end|person|hen|One who's outside the flock?
heaven|3|ends|place|hen|Where the birds are, in a way
headphone jack|0
herringbone pattern|1|hidden|clothing|tern|Zigzag on a tweed jacket
hexagon|0
hidden|2|ends|adjective|hen|Like the bird in this puzzle's theme answers
high noon|0
hoarsen|0|ends|verb|hen|Get raspy
hold your own|0
home run|0
hot kitchen|-1|end|place|hen|Bad place to be, if you can't stand it
Hudson River Raven|0|end|name|raven|Upstate flier that quoth "Nevermore"?
hyphen|3|end|thing|hen|It might join two chicks`,
  headOffAndUmiaq: `
bowl, owl|2|end|thing|owl|Dish that's hiding a hooter
brook, rook|1|end|place|rook|Stream that's hiding a chess piece
crow, row|3|whole|bird|crow|Boast, or propel a boat
drake, rake|1|whole|bird|drake|Garden tool that quacks?
finch, inch|2|whole|bird|finch|Atticus who moves slowly?
grouse, rouse|2|whole|bird|grouse|Gripe, or wake up once it loses its head
lark, ark|3|whole|bird|lark|Two-by-two transport for a songbird
plover, lover|1|whole|bird|plover|Shorebird with a sweetheart inside
robin, Obin|0|whole|bird|robin|Red-breasted sign of spring
stern, tern|0|end|adjective|tern|Strict, or a ship's back end
stilt, tilt|0|whole|bird|stilt|Wader on very long legs
swallow, wallow|3|whole|bird|swallow|Roll in the mud after a gulp
swan, wan|-1|whole|bird|swan|Lake beauty that turns pale
then, hen|0|end|adverb|hen|"And ___ what happened?"`,
  anagrams: `
condor, cordon|2|whole|bird|condor|California flier with a ten-foot spread
danger, gander, garden, ranged|3|mixed|anagram|gander|Look at a risky plot?
drake, raked|0|whole|bird|drake|Garden tool that quacks?
egret, greet|2|whole|bird|egret|Say hello to a wader
heron, Rhone|1|whole|bird|heron|Wader that could stir up a French river
kestrel, skelter|0|whole|bird|kestrel|Small falcon that might follow "helter"
kite, tike|0|whole|bird|kite|Flier with or without a string
lark, Karl|1|whole|bird|lark|Two-by-two transport for a songbird
owl, low|2|whole|bird|owl|Hooter that's feeling down
parrot, raptor|3|whole|bird|parrot|Bird that repeats as a bird of prey
pines, snipe, spine|1|mixed|anagram|snipe|Evergreens, or longs (for)
raven, Verna|0|whole|bird|raven|Poe's repetitive visitor
stork, torsk|-1|whole|bird|stork|Delivery bird
swallow, wallows|0|whole|bird|swallow|Roll in the mud after a gulp
teal, late, tale|2|whole|bird|teal|Tardy duck's story`,
};
const moreOf = key => MORE[key].trim().split('\n').map(line => {
  const [entries, stars, ...cells] = line.split('|');
  return { entries: entries.split(', '), stars: Number(stars), cells: cellsFrom(cells) };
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
  const rated = [...new Map([...MORE_RATED, ...ROWS].filter(r => r.stars || Object.keys(r.cells).length).map(r => [themeRowKey(r), r])).values()]
    .map(row => ({ atoms: row.atoms, stars: row.stars, cells: row.cells }));
  await idbPut('stars_sample', { rev: 'sample', rated, bare: {} });

  const theme = {
    id: 'sample', name: 'Bird watching', notes: 'Birds hiding in everyday phrases.\nTitle ideas: Winging It, For the Birds', 
    hidden: { levels: [], chosen: true }, columns: SAMPLE_COLUMNS, hiddenCells: {}, starred: rated.filter(r => r.stars > 0).length, rev: 'sample',
  };
  lsSave('themes', JSON.stringify({ current: theme.id, last: theme.id, themes: [theme] }));
  lsSave('themesIntro', 'done');
  lsSave('meta', JSON.stringify(meta));
  lsSave('schemaVersion', String(SCHEMA_VERSION));
  reloadThemes();
}

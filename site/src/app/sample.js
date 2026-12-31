'use strict';

// ─── Sample theme ─────────────────────────────────────────────────────────────
// Temporary: a made-up theme for ?sample, in storage of its own. Remove before merging.

import { idbClear, idbPut, openDB } from '../core/idb.js';
import { LS_PREFIX } from '../core/constants.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { reloadThemes } from '../data/themes.js';
import { SCHEMA_VERSION } from '../data/migrations.js';
import { STORED_OPTIONS } from '../ui/theme-options.js';

// entry | score | lists it's in | wordlist comment | thumbs | tags | clue
const ROWS = `
Atticus Finch|60|AB|Lawyer in "To Kill a Mockingbird"|3|end, name|He had a mockingbird on his mind
albatross|50|ABC||0||
as the crow flies|60|AB|Idiom: in a straight line|2|middle|Without any detours
bald eagle|50|ABC||1|end|Bird that's not really bald
barnstorm|40|B|Verb, 1920s stunt flying|0||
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
duck soup|60|AB|1933 Marx Brothers film|3|start, food|Easy task, or a Marx Brothers classic
eagle scout|50|ABC||1|start|
early bird|50|ABC||-1||
eat crow|50|ABC||2|end, food|Swallow one's pride
egghead|40|AC|Slightly dated insult|0||
feather one's nest|40|B|ONE'S phrase, usually avoided|-2||Too close to the theme
fly a kite|50|ABC|Usually "go fly a kite"|1|end|Emulate Ben Franklin
free as a bird|60|AB|1977 Beatles song, released 1995|0|revealer?|How you'll feel once you finish this puzzle
goosebumps|60|ABC|R. L. Stine series; also the skin thing|3|start|What down might give a goose?
gooseneck lamp|40|B||0|start|
gullible|50|ABC||2|hidden|Like a seabird that believes anything?
hard to swallow|50|AB||3|end, food|Difficult to believe, like an uncooperative bird
hawkeye|50|ABC|Iowan, M*A*S*H role or Marvel hero|1|start, name|
Jack Sparrow|60|AB|Johnny Depp role in five films|3|end, name|Captain who's always in a flap
jailbird|40|ABC||-1||
kiwi fruit|40|ABC||0|start, food|
lame duck|50|ABC||1|end|Politician who waddles out of office?
larkspur|40|AC|Flower in the buttercup family|1|start|
legal eagle|50|AB|Rhyming slang for a sharp lawyer|2|end|Lawyer who really soars
nest egg|50|ABC||0||
night owl|50|ABC||1|end|
odd duck|50|AB||1|end|One with an unusual bill?
on a lark|50|ABC||2|end|Just for fun
ostrich egg|40|B||-1|start, food|
parrotfish|40|BC|Colorful reef dweller|0|start|
peacock blue|40|B||0||
penguin suit|50|AB|Slang for a tuxedo|2|start|Formal wear that waddles down the aisle
pigeonhole|50|ABC||1|start|
raven-haired|40|B|Hyphenated in most dictionaries|0||
ravenous|50|ABC||3|hidden, food|Like a bird that could eat a horse?
Robin Hood|60|ABC|Outlaw, 1973 Disney fox, 2018 flop|2|start, name|Bird who stole from the rich?
rubber chicken|50|AB||1|end, food|Dinner circuit fare, or a clown's prop
sitting duck|50|ABC||2|end|Easy target at the pond
snipe hunt|40|B|Prank on new campers|0|start|
spring chicken|50|AB||1|end, food|
stool pigeon|50|ABC|Old gangster slang|1|end|
swallowtail|40|BC|Butterfly|0||
swan dive|50|ABC||2|start|Graceful plunge into the lake
swan song|60|ABC|Final performance|3|start|Last number at the lake?
talk turkey|50|ABC|Get down to business|2|end, food|Discuss business, or gobble
turtledove|40|ABC||0|end|
ugly duckling|50|AB|Hans Christian Andersen tale, 1843|0||
wild goose chase|60|AB|Shakespeare coined it in "Romeo and Juliet"|3|middle|Futile pursuit
wingspan|50|ABC|Also a 2019 board game about birds|0||
`.trim().split('\n').map(line => {
  const [entry, score, lists, comment, stars, tags, clue] = line.split('|');
  return { entry, score, lists, comment, stars: Number(stars), tags: tags ? tags.split(', ') : [], clue };
});

const LISTS = [['A', 'Main list', '🦉'], ['B', 'Long phrases', '📏'], ['C', 'Everyday words', '☕']];

export async function seedSample() {
  const options = STORED_OPTIONS.map(key => [key, lsLoad(key)]).filter(([, value]) => value);
  for (const key of Object.keys(localStorage)) if (key.startsWith(LS_PREFIX)) localStorage.removeItem(key);
  for (const [key, value] of options) lsSave(key, value);
  const dark = localStorage.getItem('grawlix_darkMode');
  if (dark) lsSave('darkMode', dark);
  sessionStorage.removeItem(`${LS_PREFIX}openTheme`);

  await openDB();
  await idbClear();
  const meta = [];
  for (const [id, name, value] of LISTS) {
    const rows = ROWS.filter(r => r.lists.includes(id));
    await idbPut(`data_sample${id}`, rows.map(r => [r.entry, r.score, ...(r.comment && id === r.lists[0] ? [r.comment] : [])].join(';')).join('\n'));
    meta.push({ dbKey: `sample${id}`, name, icon: { type: 'emoji', value }, url: null, enabled: true, populated: true, lastUpdated: Date.now(), rescoreRules: [], originalFilename: `${name}.txt` });
  }
  const rated = ROWS.filter(r => r.stars || r.tags.length || r.clue)
    .map(({ entry, stars, tags, clue }) => ({ atoms: [{ entry }], stars, ...(tags.length && { tags }), ...(clue && { clue }) }));
  await idbPut('stars_sample', { rev: 'sample', rated, bare: {} });

  const theme = {
    id: 'sample', name: 'Bird watching', notes: 'Birds hiding in everyday phrases.\nTitle ideas: Winging It, For the Birds', query: '', starring: true,
    hidden: { levels: [], below: null, chosen: true }, hiddenTags: [], starred: rated.filter(r => r.stars > 0).length, rev: 'sample',
  };
  lsSave('themes', JSON.stringify({ current: theme.id, last: theme.id, themes: [theme] }));
  lsSave('themesIntro', 'done');
  lsSave('meta', JSON.stringify(meta));
  lsSave('schemaVersion', String(SCHEMA_VERSION));
  reloadThemes();
}

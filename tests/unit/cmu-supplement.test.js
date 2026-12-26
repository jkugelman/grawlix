import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const LINES = readFileSync(new URL('../../site/data/cmu-supplement.dict', import.meta.url), 'utf8').trimEnd().split('\n')
  .map(line => {
    const [, word, n = '1', pron] = line.match(/^([^\s(]+)(?:\((\d+)\))? (.+)$/) ?? [line];
    return { line, word, n: +n, pron };
  });
const PHONE = /^((AA|AE|AH|AO|AW|AY|EH|ER|EY|IH|IY|OW|OY|UH|UW)[012]|B|CH|D|DH|F|G|HH|JH|K|L|M|N|NG|P|R|S|SH|T|TH|V|W|Y|Z|ZH)$/;

// Words said unstressed: "tha", "dya", the 'n' of rock 'n' roll, IN beside its stressed reading. A stress on "ler"
// has ENAMELLER rhyme with FUR.
const UNSTRESSED = new Set(['ans', 'dya', 'in', 'ler', 'n', 'othe', 'tha', 'thas', 'thed', 'thes', 'uns', 'à', 'shhs', 'tchs']);

const WORD = /^(\p{Ll}[\p{Ll}\p{M}'’]*|(?=.*\d)[a-z\d#$%.,:/]+)$/u;

const failing = holds => LINES.filter((entry, i) => !holds(entry, LINES[i - 1])).map(({ line }) => line);

test('every line is a lowercase word, or one with a digit in it, and valid phones', () => {
  assert.deepEqual(failing(({ word, pron }) => WORD.test(word) && pron?.split(' ').every(p => PHONE.test(p))), []);
});

test('a word’s readings are numbered in order, on neighboring lines', () => {
  assert.deepEqual(failing(({ word, n }, prev) => (n === 1 ? word !== prev?.word : word === prev?.word && n === prev.n + 1)), []);
  const words = LINES.filter(({ n }) => n === 1).map(({ word }) => word);
  assert.deepEqual(words.filter((word, i) => i && word <= words[i - 1]), []);
});

test('no word lists a reading twice', () => {
  const seen = new Set();
  assert.deepEqual(LINES.filter(({ word, pron }) => seen.size === seen.add(`${word} ${pron}`).size).map(({ line }) => line), []);
});

test('every reading with a vowel has a primary stress, but for words never stressed', () => {
  assert.deepEqual(failing(({ word, pron }) => !/[02]/.test(pron) || /1/.test(pron) || UNSTRESSED.has(word)), []);
});

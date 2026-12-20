#!/usr/bin/env node
/**
 * Builds data/coined-names.json, the pool behind the generator's "Learned"
 * strategy: invented names that sound like brands rather than random syllables.
 *
 * How: a letter model (each letter predicted from the 3 before it) is trained
 * on the English word list plus scripts/coined-brands.txt, with the brands
 * weighted up so the output leans toward brand shapes. Its output is then
 * filtered hard, because a raw letter model mostly produces misspelt English:
 *   - real words, and anything one edit from a real word (reads as a typo)
 *   - English prefixes/suffixes (un-, dis-, -ness, -ity...), which read as
 *     broken English rather than a coinage
 *   - anything containing, or too similar to, a training brand, or containing
 *     a distinctive opening of one (trademark risk)
 *   - shapes the radio test punishes (q without u, x/z stacks, 4-consonant runs)
 * Of what survives, only the more brand-like half is kept: names are ranked
 * by how typical their letter transitions are among the brands alone.
 * The filtering is expensive (it needs the whole word list), which is why it
 * runs here once rather than in the browser.
 *
 * Output is deterministic for a given SEED so rebuilds diff cleanly.
 *
 * Usage: node scripts/build-coined-names.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ORDER = 3;          // letters of context
const BRAND_WEIGHT = 15;  // each brand counts as this many English words
const TARGET = 30000;     // pool size; the generator never repeats a name within 20k
// Share of the pool per length. Left alone the model makes mostly 7-8 letter
// names, which lose to short ones in the generator's scoring; brands cluster at 5-7.
const LENGTH_SHARE = { 4: 0.03, 5: 0.2, 6: 0.35, 7: 0.3, 8: 0.12 };
const MIN_LEN = 4;
const MAX_LEN = 8;
const SEED = 20261220;

const root = path.join(__dirname, '..');
const eng = JSON.parse(fs.readFileSync(path.join(root, 'data/english-words.json'), 'utf8'));
const brands = [...new Set(fs.readFileSync(path.join(__dirname, 'coined-brands.txt'), 'utf8')
  .split('\n').filter(l => !l.startsWith('#')).join(' ').split(/\s+/).filter(w => /^[a-z]{3,11}$/.test(w)))];
const english = [...eng.words, ...eng.broad].filter(w => /^[a-z]{3,11}$/.test(w));
const known = new Set([...english, ...brands]);

// mulberry32: small seeded PRNG
let state = SEED;
const rand = () => {
  state |= 0; state = (state + 0x6D2B79F5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Train
const model = new Map();
const train = (w, weight) => {
  const s = '^'.repeat(ORDER) + w + '$';
  for (let i = ORDER; i < s.length; i++) {
    const ctx = s.slice(i - ORDER, i);
    if (!model.has(ctx)) model.set(ctx, new Map());
    const next = model.get(ctx);
    next.set(s[i], (next.get(s[i]) || 0) + weight);
  }
};
english.forEach(w => train(w, 1));
brands.forEach(w => train(w, BRAND_WEIGHT));

const sample = () => {
  let ctx = '^'.repeat(ORDER), out = '';
  while (out.length <= MAX_LEN) {
    const next = model.get(ctx);
    let r = rand() * [...next.values()].reduce((a, b) => a + b, 0);
    let ch = '$';
    for (const [c, n] of next) { if ((r -= n) <= 0) { ch = c; break; } }
    if (ch === '$') return out;
    out += ch; ctx = ctx.slice(1) + ch;
  }
  return null; // ran past MAX_LEN
};

// Filters
const ABC = 'abcdefghijklmnopqrstuvwxyz';
const oneEditFromKnown = w => {
  for (let i = 0; i <= w.length; i++) {
    if (i < w.length && known.has(w.slice(0, i) + w.slice(i + 1))) return true;
    for (const c of ABC) {
      if (i < w.length && known.has(w.slice(0, i) + c + w.slice(i + 1))) return true;
      if (known.has(w.slice(0, i) + c + w.slice(i))) return true;
    }
  }
  return false;
};
const ENGLISHY = /^(un|dis|re|over|under|non|pre|mis|anti|sub|inter|out)|(ness|ity|ment|tion|sion|ful|less|ous|ive|ate|ize|ise|ism|ist|able|ible|ance|ence|ing|ed|ery|ary|ory|ship|hood|ward|ers|ess)$/;
const BAD_SHAPE = /q(?!u)|[xzq].*[xzq]|[^aeiouy]{4}|(.)\1\1|[aeiou]{3}|([aeiou])\2$|^[^aeiouy]{3}/;
const bigrams = s => { const o = []; for (let i = 0; i < s.length - 1; i++) o.push(s.slice(i, i + 2)); return o; };
const dice = (a, b) => {
  const ba = bigrams(a), bb = bigrams(b), used = new Set();
  let m = 0;
  for (const g of ba) { const j = bb.findIndex((h, k) => h === g && !used.has(k)); if (j >= 0) { m++; used.add(j); } }
  return (2 * m) / (ba.length + bb.length);
};
const brandBigrams = brands.map(b => [b, b.length >= 4]);
// A brand's opening 4 letters, when no English word contains them, mark a
// fragment of that brand (kiba-, koda-, payt-): names containing one are dropped.
const englishJoined = english.join(' ');
const brandStems = [...new Set(brands.filter(b => b.length >= 5).map(b => b.slice(0, 4)))]
  .filter(st => !englishJoined.includes(st));
const tooCloseToBrand = w => brandBigrams.some(([b, long]) => (long && w.includes(b)) || dice(w, b) >= 0.7)
  || brandStems.some(st => w.includes(st));

// Brand-likeness: mean log-probability per letter transition under a small
// model trained on the brands alone (2 letters of context, add-one smoothing
// since 380 names leave most transitions unseen). The mixed model above would
// reward English-sounding joins instead.
const brandModel = new Map();
for (const b of brands) {
  const s = '^^' + b + '$';
  for (let i = 2; i < s.length; i++) {
    const ctx = s.slice(i - 2, i);
    if (!brandModel.has(ctx)) brandModel.set(ctx, new Map());
    brandModel.get(ctx).set(s[i], (brandModel.get(ctx).get(s[i]) || 0) + 1);
  }
}
const brandLikeness = w => {
  const s = '^^' + w + '$';
  let sum = 0;
  for (let i = 2; i < s.length; i++) {
    const next = brandModel.get(s.slice(i - 2, i)) || new Map();
    const total = [...next.values()].reduce((a, b) => a + b, 0);
    sum += Math.log(((next.get(s[i]) || 0) + 1) / (total + 27));
  }
  return sum / (s.length - 2);
};

// Collect twice each length's quota, then keep the more brand-like half of it.
const want = Object.fromEntries(Object.entries(LENGTH_SHARE).map(([n, f]) => [n, Math.round(TARGET * f)]));
const byLen = {};
const pool = new Set();
const full = () => Object.keys(want).every(n => (byLen[n] || 0) >= 2 * want[n]);
let tries = 0;
while (!full() && tries < TARGET * 200) {
  tries++;
  const w = sample();
  if (!w || w.length < MIN_LEN || w.length > MAX_LEN || pool.has(w)) continue;
  if (known.has(w) || BAD_SHAPE.test(w) || ENGLISHY.test(w)) continue;
  if ((byLen[w.length] || 0) >= 2 * want[w.length]) continue;
  if (oneEditFromKnown(w) || tooCloseToBrand(w)) continue;
  pool.add(w);
  byLen[w.length] = (byLen[w.length] || 0) + 1;
}

const names = Object.entries(want).flatMap(([n, k]) => [...pool].filter(w => w.length === +n)
  .map(w => [w, brandLikeness(w)]).sort((a, b) => b[1] - a[1]).slice(0, k).map(([w]) => w)).sort();
fs.writeFileSync(path.join(root, 'data/coined-names.json'), JSON.stringify({
  _source: 'Generated by scripts/build-coined-names.js from data/english-words.json and scripts/coined-brands.txt',
  names,
}));
console.log(`${names.length} names kept of ${pool.size} filtered, from ${tries} samples`);

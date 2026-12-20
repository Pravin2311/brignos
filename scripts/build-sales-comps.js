#!/usr/bin/env node
/**
 * Builds data/sales-comps.json: what names of each kind actually sold for,
 * which the generator shows instead of modelled price bands.
 *
 * Input: a folder holding domain-name-sales.tsv (columns date, domain, price,
 * venue), kept OUTSIDE this repo. The site is public and the raw sales likely
 * come from a licensed database, so only summaries are written: groups of at
 * least MIN_SALES sales, with no domain names.
 *
 * Groups come from assets/autodng-comps.js (shape, length, TLD, and a
 * compound's first or last word), the same code the page uses to look a
 * name up, so a name is always matched against the group it would be in.
 *
 * Not used:
 *  - daily reports that list only sales of $1,000 or more: mixing them in
 *    would push every group's prices up;
 *  - sales before SINCE: the file covers sales systematically from 2015, and
 *    its handful of earlier rows are famous brokered deals ($1M+ one-word
 *    .coms) that made 5-letter dictionary words show a $275,000 median.
 *
 * Usage: node scripts/build-sales-comps.js <data-dir> [--before 2020-01-01] [--out file]
 *   --before  only count sales before this date (the back-test uses this to
 *             keep test sales out of the groups)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const comps = require('../assets/autodng-comps.js');

const args = process.argv.slice(2);
const dataDir = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--before' && args[args.indexOf(a) - 1] !== '--out');
const opt = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : null; };
if (!dataDir) { console.error('Usage: node scripts/build-sales-comps.js <data-dir> [--before YYYY-MM-DD] [--out file]'); process.exit(1); }
const before = opt('before');
const SINCE = '2015-01-01';
const root = path.join(__dirname, '..');
const out = opt('out') || path.join(root, 'data/sales-comps.json');

const eng = JSON.parse(fs.readFileSync(path.join(root, 'data/english-words.json'), 'utf8'));
const words = new Set([...eng.words, ...eng.broad]);

function readSales(dir) {
  const lines = fs.readFileSync(path.join(dir, 'domain-name-sales.tsv'), 'utf8').trim().split(/\r?\n/);
  const header = lines.shift().split('\t');
  const col = name => { const i = header.indexOf(name); if (i < 0) throw new Error(`domain-name-sales.tsv has no "${name}" column`); return i; };
  const [di, ni, pi, vi] = ['date', 'domain', 'price', 'venue'].map(col);
  return lines.map(l => { const f = l.split('\t'); return { date: f[di], domain: f[ni], price: +f[pi], venue: f[vi] }; })
    .filter(s => s.price > 0 && s.domain);
}

const quantile = (sorted, p) => sorted[Math.floor(p * (sorted.length - 1))];
// Round so a published figure cannot pin down one specific sale.
const round = v => v < 1000 ? Math.round(v / 10) * 10 : Math.round(v / 100) * 100;

const sales = readSales(dataDir).filter(s => s.date >= SINCE && (!before || s.date < before));
const groups = new Map();
let used = 0, from = '9999', to = '0000';
for (const s of sales) {
  const c = comps.classify(s.domain, words);
  if (!c) continue;
  used++;
  if (s.date < from) from = s.date;
  if (s.date > to) to = s.date;
  for (const k of comps.keysFor(c)) {
    if (!groups.has(k.key)) groups.set(k.key, []);
    groups.get(k.key).push(s.price);
  }
}

const out_groups = {};
for (const [key, prices] of [...groups].sort()) {
  if (prices.length < comps.MIN_SALES) continue;
  prices.sort((a, b) => a - b);
  out_groups[key] = {
    n: prices.length,
    p25: round(quantile(prices, 0.25)), p50: round(quantile(prices, 0.5)),
    p75: round(quantile(prices, 0.75)), p90: round(quantile(prices, 0.9)),
    over1k: Math.round(1000 * prices.filter(p => p >= 1000).length / prices.length) / 1000,
  };
}

fs.writeFileSync(out, JSON.stringify({
  _source: 'Summaries of reported domain sales, built by scripts/build-sales-comps.js. Groups of fewer than ' +
    comps.MIN_SALES + ' sales are left out; no individual sales are included.',
  sales_from: from.slice(0, 7), sales_to: to.slice(0, 7), sales_used: used,
  note: 'Mostly investor auctions (GoDaddy, NameJet, DropCatch): wholesale prices. Retail sales to end users run higher. Sales under $100 are not reported.',
  groups: out_groups,
}));
console.log(`${Object.keys(out_groups).length} groups from ${used} sales (${from.slice(0, 7)} to ${to.slice(0, 7)}) -> ${path.relative(process.cwd(), out)}`);

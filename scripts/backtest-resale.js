#!/usr/bin/env node
/**
 * Back-tests the generator's resale figures against real sale prices.
 *
 * Builds comparable-sales groups from sales BEFORE the cutoff date, then
 * checks them on sales FROM the cutoff on, which the groups never saw. If the
 * ranges are honest, about half of the test sales land inside the "middle
 * half" range, a quarter below it, and a tenth above the 90th percentile.
 *
 * If the page still has the old modelled price bands (scoreResaleValue's
 * priceBand), the same test sales are scored against those too.
 *
 * The raw sales stay outside this repo (see build-sales-comps.js).
 *
 * Usage: node scripts/backtest-resale.js <data-dir> [--cutoff 2020-01-01] [--sample 20000]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const comps = require('../assets/autodng-comps.js');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const dataDir = args[0] && !args[0].startsWith('--') ? args[0] : null;
if (!dataDir) { console.error('Usage: node scripts/backtest-resale.js <data-dir> [--cutoff 2020-01-01] [--sample 20000]'); process.exit(1); }
const CUTOFF = opt('cutoff', '2020-01-01');
const SAMPLE = parseInt(opt('sample', '20000'), 10);
const ROOT = path.join(__dirname, '..');

// 1. Groups from training sales only
const trainFile = path.join(os.tmpdir(), `sales-comps-before-${CUTOFF}.json`);
execFileSync(process.execPath, [path.join(__dirname, 'build-sales-comps.js'), dataDir, '--before', CUTOFF, '--out', trainFile], { stdio: 'inherit' });
const train = JSON.parse(fs.readFileSync(trainFile, 'utf8'));
fs.unlinkSync(trainFile);

const eng = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/english-words.json'), 'utf8'));
const words = new Set([...eng.words, ...eng.broad]);

// 2. Test sales: from the cutoff on, every Nth so the sample spreads evenly
const lines = fs.readFileSync(path.join(dataDir, 'domain-name-sales.tsv'), 'utf8').trim().split(/\r?\n/);
const header = lines.shift().split('\t');
const [di, ni, pi] = ['date', 'domain', 'price'].map(c => header.indexOf(c));
let test = lines.map(l => l.split('\t')).filter(f => f[di] >= CUTOFF && +f[pi] > 0)
  .map(f => ({ domain: f[ni].toLowerCase(), price: +f[pi] }));
const step = Math.max(1, Math.floor(test.length / SAMPLE));
test = test.filter((_, i) => i % step === 0);

// 3. Old model, if the page still has it
let legacy = null;
try {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const main = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
  const el = () => ({ value: '', checked: false, hidden: false, innerHTML: '', textContent: '', style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, appendChild() {}, setAttribute() {},
    insertAdjacentHTML() {}, querySelectorAll: () => [], querySelector: () => null });
  const store = () => ({ getItem: () => null, setItem() {}, removeItem() {} });
  const els = {};
  const ctx = { console: { log() {}, warn() {}, error() {} }, Math, JSON, Set, Map, Promise, setTimeout, clearTimeout,
    setInterval() {}, localStorage: store(), sessionStorage: store(),
    document: { getElementById: id => els[id] || (els[id] = el()), querySelectorAll: () => [], querySelector: () => null,
      addEventListener() {}, createElement: el, body: el(), documentElement: el() },
    location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} }, navigator: {},
    autodngKeys: { get: () => '', getProvider: () => '', getModel: () => '', on() {}, onChange() {} },
    autodngRdap: { lookup: async () => 'unknown' }, autodngComps: comps,
    fetch: async u => ({ ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, String(u).replace(/^\.?\//, '').split('?')[0]), 'utf8')) }),
    gtag() {}, dataLayer: [] };
  ctx.window = ctx; ctx.addEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(main, ctx);
  legacy = { ctx };
} catch (e) { console.warn('Could not load the page engine; skipping the old-model comparison:', e.message); }

const quantile = (s, p) => s[Math.floor(p * (s.length - 1))];
const pct = (k, n) => (100 * k / Math.max(1, n)).toFixed(1) + '%';
function spearman(a, b) {
  const rank = xs => { const idx = xs.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(xs.length);
    for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; } return r; };
  const ra = rank(a), rb = rank(b), m = (a.length - 1) / 2;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { num += (ra[i] - m) * (rb[i] - m); da += (ra[i] - m) ** 2; db += (rb[i] - m) ** 2; }
  return num / Math.sqrt(da * db);
}
// Typical miss as a multiple: 2.0x means half the sales were within 2x of the figure.
const factorError = (est, act) => {
  const e = est.map((v, i) => Math.abs(Math.log(act[i] / v))).sort((x, y) => x - y);
  return Math.exp(quantile(e, 0.5)).toFixed(2) + 'x';
};

(async () => {
  // New: comparable-sales ranges
  const rows = [];
  for (const t of test) { const e = comps.estimate(t.domain, train, words); if (e && e.n) rows.push({ ...t, e }); }
  const a = rows.map(r => r.price);
  console.log(`\nBack-test: groups from sales before ${CUTOFF} (${train.sales_used} sales), tested on ${test.length} later sales`);
  console.log(`\nComparable-sales ranges (new)`);
  console.log(`  coverage: ${pct(rows.length, test.length)} of test sales had a group with ${comps.MIN_SALES}+ sales`);
  console.log(`  inside the middle-half range: ${pct(rows.filter(r => r.price >= r.e.p25 && r.price <= r.e.p75).length, rows.length)} (honest: ~50%)`);
  console.log(`  below it: ${pct(rows.filter(r => r.price < r.e.p25).length, rows.length)} (~25%) · above the 90th percentile: ${pct(rows.filter(r => r.price > r.e.p90).length, rows.length)} (~10%)`);
  console.log(`  typical miss vs the median: ${factorError(rows.map(r => r.e.median), a)} · rank correlation with price: ${spearman(rows.map(r => r.e.median), a).toFixed(3)}`);
  const byLevel = {};
  for (const r of rows) (byLevel[r.e.level] ??= []).push(r);
  for (const [lvl, rs] of Object.entries(byLevel))
    console.log(`    ${lvl.padEnd(13)} ${String(rs.length).padStart(6)} sales · inside middle half ${pct(rs.filter(r => r.price >= r.e.p25 && r.price <= r.e.p75).length, rs.length)}`);

  // Old: modelled price bands
  if (legacy) {
    await vm.runInContext('loadAftermarketIntel()', legacy.ctx);
    const score = vm.runInContext('n => { const r = scoreResaleValue(n); return r && r.priceBand ? { low: r.priceBand.low, high: r.priceBand.high } : null; }', legacy.ctx);
    const old = [];
    for (const r of rows) { const sld = r.domain.slice(0, r.domain.indexOf('.')); const b = score(sld); if (b) old.push({ ...r, b }); }
    if (old.length) {
      const oa = old.map(r => r.price);
      console.log(`\nModelled price bands (old), same test sales`);
      console.log(`  inside the claimed range: ${pct(old.filter(r => r.price >= r.b.low && r.price <= r.b.high).length, old.length)}`);
      console.log(`  below its low end: ${pct(old.filter(r => r.price < r.b.low).length, old.length)}`);
      console.log(`  typical miss vs the band's middle: ${factorError(old.map(r => (r.b.low + r.b.high) / 2), oa)} · rank correlation with price: ${spearman(old.map(r => (r.b.low + r.b.high) / 2), oa).toFixed(3)}`);
    } else console.log('\n(The page no longer has modelled price bands, so there is no old-model comparison.)');
  }
})().catch(e => { console.error(e); process.exit(1); });

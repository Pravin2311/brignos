#!/usr/bin/env node
/**
 * Benchmark for the name generator's local engine. Runs the engine from
 * index.html headless (no browser, no AI, no domain lookups) and reports, per
 * generation mode:
 *   - gate:     mean gate score, and the share Strict would keep
 *   - overall:  mean overall score
 *   - radio:    mean radio-test score (can a listener spell it?)
 *   - stutter:  share of names with repeated letter patterns (Toruu, Vokoo)
 *   - top 20:   which strategies win a batch, simulated as the top 20 of 120
 *               by the page's ranking, averaged over many batches
 *   - sample:   one simulated batch, to read by eye
 *
 * Math.random is seeded, so the same code gives the same numbers: run it on a
 * branch and on main and compare. Scores say nothing about taste, so always
 * read the sample too.
 *
 * Usage: node scripts/eval-generator.js [--n 400] [--seed 1] [--mode brandable] [--json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const MODES = ['everything', 'brandable', 'realword', 'atomic', 'aftermarket'];
const INDUSTRY = 'AI Agents & Automation';
const BATCH = 20, POOL = 120, BATCHES = 30;

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const N = parseInt(opt('n', '400'), 10);
const SEED = parseInt(opt('seed', '1'), 10);
const modes = opt('mode') ? [opt('mode')] : MODES;
const asJson = args.includes('--json');

// mulberry32
function seeded(seed) {
  let s = seed;
  return () => {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The page's main script is its largest inline <script>.
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const main = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];

// Just enough DOM and browser surface for the script to load.
const el = () => ({
  value: '', checked: false, hidden: false, innerHTML: '', textContent: '', style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, appendChild() {}, setAttribute() {}, insertAdjacentHTML() {},
  querySelectorAll: () => [], querySelector: () => null,
});
const els = {};
const storage = () => ({ getItem: () => null, setItem() {}, removeItem() {} });
const seededMath = Object.create(Math);
seededMath.random = seeded(SEED);
const ctx = {
  console: { log() {}, warn() {}, error: console.error }, Math: seededMath, JSON, Set, Map, Promise,
  setTimeout, clearTimeout, setInterval() {}, localStorage: storage(), sessionStorage: storage(),
  document: {
    getElementById: id => els[id] || (els[id] = el()), querySelectorAll: () => [], querySelector: () => null,
    addEventListener() {}, createElement: el, body: el(), documentElement: el(),
  },
  location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} }, navigator: {},
  autodngKeys: { get: () => '', getProvider: () => '', getModel: () => '', on() {}, onChange() {} },
  autodngRdap: { lookup: async () => 'unknown' },
  autodngQuality: require(path.join(ROOT, 'assets/autodng-quality.js')),
  fetch: async url => {
    const file = path.join(ROOT, String(url).replace(/^\.?\//, '').split('?')[0]);
    return { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  },
  gtag() {}, dataLayer: [],
};
ctx.window = ctx;
ctx.addEventListener = () => {};
vm.createContext(ctx);
vm.runInContext(main, ctx);

const mean = xs => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const pct = (k, n) => Math.round(1000 * k / Math.max(1, n)) / 10;

(async () => {
  await vm.runInContext(`Promise.all(['loadEnglishData', 'loadFamousBrands', 'loadNameQuality', 'loadAftermarketIntel', 'loadCoinedNames', 'loadSpellingTrigrams', 'loadSalesComps'].map(f => typeof globalThis[f] === 'function' ? globalThis[f]() : null))`, ctx);
  ctx.__industry = INDUSTRY;
  const generate = vm.runInContext(`(mode, n) => {
    document.getElementById('genMode').value = mode;
    return localGenerate(n, __industry, mode, '').map(c => {
      const g = qualityGate(c.name, __industry), s = scoreAll(c.name, __industry);
      return { name: c.name, strategy: c.strategy, gate: g.gateScore,
        overall: s.overall,
        // what the page ranks by (overall plus taste and name quality)
        rank: typeof rankScore === 'function' ? rankScore({ name: c.name, strategy: c.strategy, scores: s }) : s.overall,
        radio: radioTestScore(c.name).score, stutter: hasMorphemeStutter(c.name) };
    });
  }`, ctx);
  const strictGate = vm.runInContext(`typeof STRICT_GATE === 'number' ? STRICT_GATE : 50`, ctx);

  const report = {};
  for (const mode of modes) {
    const names = generate(mode, N);
    const mix = {};
    let sample = [];
    for (let b = 0; b < BATCHES; b++) {
      const top = generate(mode, POOL).sort((x, y) => y.rank - x.rank).slice(0, BATCH);
      for (const x of top) mix[x.strategy] = (mix[x.strategy] || 0) + 1;
      if (b === 0) sample = top.map(x => x.name);
    }
    report[mode] = {
      n: names.length,
      gate: Math.round(10 * mean(names.map(x => x.gate))) / 10,
      strictKeeps: pct(names.filter(x => x.gate >= strictGate).length, names.length),
      overall: Math.round(10 * mean(names.map(x => x.overall))) / 10,
      radio: Math.round(10 * mean(names.map(x => x.radio))) / 10,
      stutter: pct(names.filter(x => x.stutter).length, names.length),
      top20: Object.fromEntries(Object.entries(mix).sort((a, b) => b[1] - a[1])
        .map(([k, v]) => [k, pct(v, BATCH * BATCHES)])),
      sample,
    };
  }

  if (asJson) { console.log(JSON.stringify({ seed: SEED, n: N, report }, null, 2)); return; }
  console.log(`Generator benchmark: ${N} names per mode, seed ${SEED}, top ${BATCH} of ${POOL} over ${BATCHES} batches\n`);
  for (const [mode, r] of Object.entries(report)) {
    console.log(`${mode}`);
    console.log(`  gate ${r.gate} (Strict keeps ${r.strictKeeps}%) · overall ${r.overall} · radio ${r.radio} · stutter ${r.stutter}%`);
    console.log(`  top 20: ${Object.entries(r.top20).map(([k, v]) => `${k} ${v}%`).join(', ')}`);
    console.log(`  sample: ${r.sample.join(' ')}\n`);
  }
})().catch(e => { console.error(e); process.exit(1); });

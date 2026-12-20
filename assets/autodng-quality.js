/* ============================================================
   autoDNG — name quality: would a company plausibly pick this?

   The generator's overall score was built from hand-set rules
   (pronounceability, memorability, sound symbolism...). Against
   795 names judged by eye as good or bad brand names, it ranked
   them slightly worse than chance (AUC 0.455): it could not tell
   Graxer or Tandem from Fusigh, Licient or Pueziglonk.

   This is a small logistic model trained on those judgements
   (scripts/build-name-quality.js), scoring 0.77 AUC on names it
   was not trained on. It looks only at the name's shape: length,
   whether it is a word or two words joined, syllables, vowel and
   consonant runs, rare letters, and which letter pairs it uses
   (Twierl and Smaurk lose on their pairs; -ix, -on, -a gain).

   The same features() runs in the browser and in the build
   script, so the page scores names exactly as the model was
   trained.

   Exposes window.autodngQuality = { features, probability }
   and module.exports in Node.
   ============================================================ */
(function (global) {
  'use strict';

  var LETTERS = '^abcdefghijklmnopqrstuvwxyz$';

  // Same rule as the page's countSyllables.
  function syllables(w) {
    w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    var m = w.match(/[aeiouy]{1,2}/g);
    return m ? m.length : 1;
  }

  function runs(lo, re) {
    var m = lo.match(re) || [''], best = 0;
    for (var i = 0; i < m.length; i++) if (m[i].length > best) best = m[i].length;
    return best;
  }

  // words: a Set of common English words, or null if not loaded (the two
  // word features then read 0, which costs a little accuracy).
  function features(name, words) {
    var lo = String(name).toLowerCase().replace(/[^a-z]/g, '');
    var isWord = words && words.has(lo) ? 1 : 0, comp = 0;
    if (words && !isWord) for (var k = 3; k <= lo.length - 3; k++) if (words.has(lo.slice(0, k)) && words.has(lo.slice(k))) { comp = 1; break; }
    var vowels = (lo.match(/[aeiouy]/g) || []).length;
    var vpairs = (lo.match(/[aeiou][aeiou]/g) || []).filter(function (p) { return p[0] !== p[1]; }).length;
    var syl = syllables(lo), vr = vowels / Math.max(1, lo.length);
    var dense = [lo.length, isWord, comp, syl, vr, vr * vr, runs(lo, /[^aeiouy]+/g), runs(lo, /[aeiouy]+/g), vpairs,
      /(.)\1/.test(lo) ? 1 : 0, /[aeiouy]$/.test(lo) ? 1 : 0, (lo.match(/[qxzjvwk]/g) || []).length];
    for (var L = 4; L <= 11; L++) dense.push(lo.length === L ? 1 : 0);
    dense.push(comp * lo.length, syl * syl);
    var s = '^' + lo + '$', pairs = [];
    for (var i = 0; i < s.length - 1; i++) {
      var a = LETTERS.indexOf(s[i]), b = LETTERS.indexOf(s[i + 1]);
      if (a >= 0 && b >= 0) pairs.push(s[i] + s[i + 1]);
    }
    return { dense: dense, pairs: pairs };
  }

  // model: data/name-quality.json. Returns 0..1, the chance the name would be
  // judged good.
  function probability(model, name, words) {
    var f = features(name, words), t = model.b, seen = {};
    for (var j = 0; j < f.dense.length; j++) t += (f.dense[j] - model.mu[j]) / model.sd[j] * model.w[j];
    for (var p = 0; p < f.pairs.length; p++) {
      var g = f.pairs[p];
      if (seen[g]) continue;   // presence, not count, as in training
      seen[g] = true;
      if (model.pairs[g]) t += model.pairs[g];
    }
    return 1 / (1 + Math.exp(-t));
  }

  var api = { features: features, probability: probability };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.autodngQuality = api;
})(typeof window !== 'undefined' ? window : this);

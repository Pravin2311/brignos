/* ============================================================
   autoDNG — comparable-sales estimate for a domain name

   Replaces modelled price bands, which a back-test against ~20,000
   real .com sales found ran about 10x high (names labelled "Premium
   brandable, $3,500-9,000" sold for a median of $304) and did not
   rank names by price at all.

   Instead: describe what names of the same kind actually sold for.
   data/sales-comps.json holds summaries of real sales grouped by
   shape (dictionary word / two-word compound / invented), length,
   TLD and, for compounds, their first or last word. It holds no
   individual sales, and every group has at least MIN_SALES of them.

   The same classify() runs in the browser and in
   scripts/build-sales-comps.js, so a name is always matched against
   the group it would have been counted in.

   Exposes window.autodngComps = { classify, keysFor, estimate, MIN_SALES }
   and module.exports in Node.
   ============================================================ */
(function (global) {
  'use strict';

  var MIN_SALES = 30;

  function lenBucket(n) { return n >= 10 ? '10+' : String(n); }

  // words: a Set of lowercase English words. Returns null for names the
  // generator never makes (digits, hyphens, non-ASCII).
  function classify(domain, words) {
    var lo = String(domain).toLowerCase().trim();
    var dot = lo.indexOf('.');
    var sld = dot > 0 ? lo.slice(0, dot) : lo;
    var tld = dot > 0 ? lo.slice(dot) : '.com';
    if (!/^[a-z]{2,20}$/.test(sld)) return null;
    var shape = 'invented', head = '', tail = '';
    if (words.has(sld)) shape = 'dictionary';
    else {
      for (var i = 3; i <= sld.length - 3; i++) {
        if (words.has(sld.slice(0, i)) && words.has(sld.slice(i))) {
          shape = 'compound'; head = sld.slice(0, i); tail = sld.slice(i); break;
        }
      }
    }
    return { sld: sld, tld: tld, shape: shape, len: lenBucket(sld.length), head: head, tail: tail };
  }

  // Group keys from most to least specific. The build script counts a sale
  // in every key; the estimate uses the first key with enough sales.
  function keysFor(c) {
    var keys = [];
    if (c.shape === 'compound') {
      keys.push({ key: c.tld + '|compound|tail:' + c.tail, level: 'word', what: 'compounds ending in "' + c.tail + '"' });
      keys.push({ key: c.tld + '|compound|head:' + c.head, level: 'word', what: 'compounds starting with "' + c.head + '"' });
    }
    var shapeName = c.shape === 'dictionary' ? 'single dictionary words' : c.shape === 'compound' ? 'two-word compounds' : 'invented names';
    keys.push({ key: c.tld + '|' + c.shape + '|len:' + c.len, level: 'shape+length', what: c.len + '-letter ' + shapeName });
    keys.push({ key: c.tld + '|' + c.shape, level: 'shape', what: shapeName });
    return keys;
  }

  // comps: the parsed sales-comps.json. Returns null when no group has
  // enough sales: the caller then shows no figure at all.
  function estimate(domain, comps, words) {
    if (!comps || !words) return null;
    var c = classify(domain, words);
    if (!c) return null;
    var keys = keysFor(c);
    for (var i = 0; i < keys.length; i++) {
      var g = comps.groups[keys[i].key];
      if (g && g.n >= MIN_SALES) {
        // Word-level groups are the closest match the data allows; nothing is
        // ever "high" because these are sales of other names.
        var confidence = keys[i].level === 'word' && g.n >= 100 ? 'medium' : 'low';
        return {
          shape: c.shape, tld: c.tld, level: keys[i].level, confidence: confidence,
          what: keys[i].what + ' (' + c.tld + ')',
          n: g.n, p25: g.p25, median: g.p50, p75: g.p75, p90: g.p90, over1k: g.over1k,
        };
      }
    }
    return { shape: c.shape, tld: c.tld, level: 'none', confidence: 'none', n: 0 };
  }

  var api = { classify: classify, keysFor: keysFor, estimate: estimate, MIN_SALES: MIN_SALES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.autodngComps = api;
})(typeof window !== 'undefined' ? window : this);

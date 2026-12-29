/**
 * search.js — Lumen'ın arama katmanı
 *
 * Eski cihazlar için ES5 yazıldı: modül yok, async/await yok, Promise yok.
 * MiniSearch kaldırıldı; yerine dizin satırları üzerinde doğrudan tarama
 * yapan küçük ve bağımsız bir motor var (44 bin satır modern cihazda birkaç
 * milisaniye, eski cihazda yüz milisaniye altıdır).
 *
 * Türkçe'ye özel iki karar korunur:
 *
 * 1. Harf katlaması. "oglan" yazıp "oğlan"ı, "islak" yazıp "ıslak"ı bulmak.
 *    Hem kelime hem sorgu aynı fonksiyondan geçer.
 *
 * 2. Türkçe küçük harfe çevirme. "İ" → "i", "I" → "ı". Eski tarayıcılarda
 *    toLocaleLowerCase('tr') güvenilir değildir; harfler elle eşlenir.
 */
(function (root) {
  'use strict';

  var FOLD = {
    'ı': 'i', 'İ': 'i', 'ğ': 'g', 'Ğ': 'g', 'ü': 'u', 'Ü': 'u',
    'ş': 's', 'Ş': 's', 'ö': 'o', 'Ö': 'o', 'ç': 'c', 'Ç': 'c',
    'â': 'a', 'î': 'i', 'û': 'u'
  };

  function trim(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  /** Arama için normalleştirme: tr küçük harf + aksan katlama. */
  function fold(s) {
    var x = String(s == null ? '' : s);
    // Türkçe büyük harf eşlemesi (yerel ayardan bağımsız)
    x = x.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
    x = x.replace(/[ıİğĞüÜşŞöÖçÇâîû]/g, function (c) { return FOLD[c] || c; });
    if (typeof x.normalize === 'function') {
      try { x = x.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* yok say */ }
    }
    return x;
  }

  var rows = [];
  var ready = false;

  /** Dizini kurar. Satırlar: { w, pos, tr }. */
  function build(indexRows) {
    rows = [];
    var src = indexRows || [];
    for (var i = 0; i < src.length; i++) {
      var r = src[i];
      if (!r || !r.w) continue;
      rows.push({
        w: String(r.w),
        pos: r.pos || '',
        tr: r.tr || '',
        fw: fold(r.w),
        ft: fold(r.tr)
      });
    }
    ready = true;
    return rows.length;
  }

  function isReady() { return ready; }

  function reset() { rows = []; ready = false; }

  function size() { return rows.length; }

  /** Bir terimin bir satırdaki puanı. 0 = eşleşme yok. */
  function scoreRow(r, ft) {
    var fw = r.fw;
    if (fw === ft) return 1000 + Math.max(0, 40 - fw.length);
    if (ft.length <= 2) return fw.indexOf(ft) === 0 ? 600 : 0;
    if (fw.indexOf(ft) === 0) return 600;
    if (fw.indexOf(ft) > 0) return 350;
    if (r.ft && r.ft.indexOf(ft) >= 0) return 200;
    return 0;
  }

  /** Tüm terimlerin eşleştiği satırlar (AND). */
  function scan(terms) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var total = 0;
      var ok = true;
      for (var j = 0; j < terms.length; j++) {
        var s = scoreRow(r, terms[j]);
        if (!s) { ok = false; break; }
        total += s;
      }
      if (ok) out.push({ row: r, score: total });
    }
    return out;
  }

  function sortHits(hits) {
    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.row.w.length !== b.row.w.length) return a.row.w.length - b.row.w.length;
      return a.row.w < b.row.w ? -1 : (a.row.w > b.row.w ? 1 : 0);
    });
    return hits;
  }

  /* ------------------------------------------------------------ yazım hatası */

  /** Sınırlı Levenshtein uzaklığı. */
  function editDistance(a, b, max) {
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (i = 1; i <= la; i++) {
      cur[0] = i;
      var ca = a.charCodeAt(i - 1);
      for (j = 1; j <= lb; j++) {
        var cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        var v = prev[j] + 1;
        var t = cur[j - 1] + 1; if (t < v) v = t;
        t = prev[j - 1] + cost; if (t < v) v = t;
        cur[j] = v;
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[lb];
  }

  /**
   * Tek terimli sorguda hiç sonuç yoksa yakın yazımlı kelimeleri bulur.
   * Uzun kelimede 2, kısa kelimede 1 harf farkına izin verilir.
   */
  function fuzzy(ft, limit) {
    if (ft.length < 3) return [];
    var max = ft.length >= 7 ? 2 : 1;
    var prefix = ft.substr(0, 2);
    var hits = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var fw = r.fw;
      if (!fw || fw.substr(0, 2) !== prefix) continue;
      if (Math.abs(fw.length - ft.length) > max) continue;
      var d = editDistance(fw, ft, max);
      if (d <= max) hits.push({ row: r, score: -d, dist: d });
    }
    hits.sort(function (a, b) {
      if (a.dist !== b.dist) return a.dist - b.dist;
      if (a.row.w.length !== b.row.w.length) return a.row.w.length - b.row.w.length;
      return a.row.w < b.row.w ? -1 : 1;
    });
    return hits.slice(0, limit || 10);
  }

  function toHits(hits, limit) {
    var out = [];
    for (var i = 0; i < hits.length && i < limit; i++) {
      var h = hits[i].row;
      out.push({ w: h.w, pos: h.pos, tr: h.tr, score: hits[i].score });
    }
    return out;
  }

  /**
   * Arama yapar.
   * @param {string} q
   * @param {number} [limit]
   * @returns {Array<{w,pos,tr,score}>}
   */
  function search(q, limit) {
    limit = limit == null ? 30 : limit;
    var query = trim(q);
    if (!ready || !query) return [];

    var parts = query.split(/\s+/);
    var terms = [];
    for (var i = 0; i < parts.length; i++) {
      var ft = fold(parts[i]);
      if (ft) terms.push(ft);
    }
    if (!terms.length) return [];

    var hits = sortHits(scan(terms));

    // Tek terim ve hiç eşleşme yoksa yazım hatası olabilir: bulanık dene.
    if (!hits.length && terms.length === 1) {
      hits = fuzzy(terms[0], limit);
    }

    return toHits(hits, limit);
  }

  /**
   * "Şunu mu demek istedin?" önerileri.
   * Çok kelimeli sorguda terimleri OR ile dener; hiç eşleşmeyen terim için
   * yakın yazım arar. Aynı kelime bir kez döner.
   */
  function suggest(q, limit) {
    limit = limit == null ? 3 : limit;
    var query = trim(q);
    if (!ready || query.length < 3) return [];

    var parts = query.split(/\s+/);
    var seen = {};
    var out = [];
    for (var i = 0; i < parts.length && out.length < limit; i++) {
      var ft = fold(parts[i]);
      if (!ft || ft.length < 2) continue;
      var hits = sortHits(scan([ft]));
      if (!hits.length) hits = fuzzy(ft, 8);
      for (var j = 0; j < hits.length && out.length < limit; j++) {
        var r = hits[j].row;
        var key = r.fw;
        if (Object.prototype.hasOwnProperty.call(seen, key)) continue;
        seen[key] = true;
        out.push({ w: r.w, pos: r.pos, tr: r.tr });
      }
    }
    return out;
  }

  /**
   * Rastgele madde: çevirisi olan, 4–12 harf, tek kelime, küçük harfle başlayan.
   * Özel adlar (büyük harf başlar) elenir.
   */
  function random() {
    if (!rows.length) return null;
    for (var i = 0; i < 50; i++) {
      var r = rows[(Math.random() * rows.length) | 0];
      if (!r || !r.tr) continue;
      var w = r.w;
      if (w.length < 4 || w.length > 12) continue;
      if (!/^[a-z]+$/.test(r.fw) || r.fw.length !== w.length) continue;
      if (w.charAt(0) !== w.charAt(0).toLowerCase()) continue;
      return w;
    }
    return null;
  }

  var api = {
    fold: fold, build: build, search: search, suggest: suggest,
    random: random, isReady: isReady, reset: reset, size: size
  };

  root.LumenSearch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);

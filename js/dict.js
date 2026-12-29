/**
 * dict.js — sözlük verisi katmanı (XHR, ES5)
 *
 * Eski cihazlarda fetch/Promise yoktur; XMLHttpRequest her yerde vardır.
 * Veri iki katmanlıdır ve bu yapı korunur:
 *
 *   data/<dir>/index.json   tüm kelimelerin kısa listesi (arama için bir kez)
 *   data/<dir>/<harf>.json  o harfin tam maddeleri (yalnızca açılan kelime)
 *   data/freedict/<harf>.json  ikinci kaynak: GPL-2.0+, ayrı dosyalar
 *
 * Kalıcı önbellek uygulamada DEĞİL, tarayıcıdadır: modern tarayıcıda service
 * worker veri isteklerini ağ-öncelikli önbelleğe alır; eski tarayıcıda
 * sözlük her açılışta ağdan gelir (bellekte oturum boyunca kalır).
 *
 * Lisans kuralı korunur: Wiktionary (CC BY-SA 4.0) ile FreeDict (GPL-2.0+)
 * hiçbir dosyada birleşmez; yalnızca bellekte, madde gösterilirken bir araya
 * gelir (GPLv2 §2 "mere aggregation").
 */
(function (root) {
  'use strict';

  var manifest = null;
  var indexes = {};
  var chunks = {};
  var freeDicts = {};

  var TR_FOLD = {
    'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g', 'ı': 'i', 'I': 'i', 'İ': 'i',
    'ö': 'o', 'Ö': 'o', 'ş': 's', 'Ş': 's', 'ü': 'u', 'Ü': 'u'
  };

  /** Türkçe harfleri ASCII'ye indirger — parça adlarıyla eşleşmek için. */
  function chunkOf(word) {
    var first = String(word == null ? '' : word).replace(/^\s+|\s+$/g, '').charAt(0);
    if (!first) return '_';
    var folded = (TR_FOLD[first] || first).toLowerCase();
    return /[a-z]/.test(folded) ? folded : '_';
  }

  function trLower(s) {
    return String(s == null ? '' : s).replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
  }

  function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  function copy(o) {
    var c = {};
    for (var k in o) if (hasOwn(o, k)) c[k] = o[k];
    return c;
  }

  /* ---------------------------------------------------------------- getirme */

  function getJson(url, cb) {
    var xhr;
    try { xhr = new XMLHttpRequest(); }
    catch (e) { cb(new Error('Bu tarayıcı veri isteyemiyor.')); return; }
    try { xhr.open('GET', url, true); } catch (e2) { cb(e2); return; }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        var data;
        try { data = JSON.parse(xhr.responseText); }
        catch (e3) { cb(new Error('Sunucu geçersiz veri döndürdü.')); return; }
        cb(null, data);
      } else {
        var err = new Error('Veri alınamadı (' + (xhr.status || 'bağlantı yok') + ').');
        err.status = xhr.status;
        cb(err);
      }
    };
    try { xhr.send(); } catch (e4) { cb(e4); }
  }

  /* ---------------------------------------------------------------- manifest */

  function loadManifest(cb) {
    if (manifest) { cb(null, manifest); return; }
    getJson('data/manifest.json', function (err, m) {
      if (err) { cb(err); return; }
      manifest = m || {};
      cb(null, manifest);
    });
  }

  /* ------------------------------------------------------- dizin (arama) */

  function loadIndex(dir, cb) {
    if (indexes[dir]) { cb(null, indexes[dir]); return; }
    getJson('data/' + dir + '/index.json', function (err, raw) {
      if (err) {
        var e = new Error('Sözlük dizini yüklenemedi. Bağlantını kontrol et.');
        e.offline = true;
        cb(e);
        return;
      }
      var rows = [];
      for (var i = 0; i < raw.length; i++) {
        var r = raw[i];
        if (Object.prototype.toString.call(r) === '[object Array]') {
          rows.push({ w: r[0], pos: r[1] || '', tr: r[2] || '' });
        } else if (r && r.w) {
          rows.push({ w: r.w, pos: r.pos || '', tr: r.tr || '' });
        }
      }
      indexes[dir] = rows;
      cb(null, rows);
    });
  }

  /* ------------------------------------------------------------ tam madde */

  function mergeEntries(a, b) {
    var i, k, j;
    for (i = 0; i < (b.s || []).length; i++) {
      var s = b.s[i];
      var exists = false;
      for (j = 0; j < (a.s || []).length; j++) {
        if (a.s[j].pos === s.pos && a.s[j].def === s.def) { exists = true; break; }
      }
      if (!exists) { if (!a.s) a.s = []; a.s.push(s); }
    }
    var keys = ['syn', 'ant', 'rel', 'der'];
    for (k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (!b[key]) continue;
      var merged = (a[key] || []).slice();
      for (i = 0; i < b[key].length; i++) {
        if (merged.indexOf(b[key][i]) < 0) merged.push(b[key][i]);
      }
      a[key] = merged;
    }
    if (!a.ipa && b.ipa) a.ipa = b.ipa;
    if (!a.aud && b.aud) a.aud = b.aud;
    if (!a.ety && b.ety) a.ety = b.ety;
    if (!a.syl && b.syl) a.syl = b.syl;
  }

  function loadChunk(dir, letter, cb) {
    var key = dir + '/' + letter;
    if (chunks[key]) { cb(null, chunks[key]); return; }
    getJson('data/' + dir + '/' + letter + '.json', function (err, rows) {
      if (err) { cb(err); return; }
      var byWord = {}, byLower = {};
      for (var i = 0; i < rows.length; i++) {
        var e = rows[i];
        if (!e || !e.w) continue;
        if (hasOwn(byWord, e.w)) mergeEntries(byWord[e.w], e);
        else byWord[e.w] = e;
        var low = trLower(e.w);
        if (!hasOwn(byLower, low)) byLower[low] = byWord[e.w];
      }
      var chunk = { byWord: byWord, byLower: byLower };
      chunks[key] = chunk;
      cb(null, chunk);
    });
  }

  function findIn(dir, word, cb) {
    loadChunk(dir, chunkOf(word), function (err, chunk) {
      if (err) { cb(err); return; }
      var hit = hasOwn(chunk.byWord, word) ? chunk.byWord[word] : null;
      if (!hit) {
        var low = trLower(word);
        if (hasOwn(chunk.byLower, low)) hit = chunk.byLower[low];
      }
      cb(null, hit || null);
    });
  }

  /* ------------------------------------------------- ikinci katman (FreeDict) */

  function loadFreeDict(letter, cb) {
    if (hasOwn(freeDicts, letter)) {
      cb(null, freeDicts[letter]);
      return;
    }
    getJson('data/freedict/' + letter + '.json', function (err, obj) {
      if (err) { freeDicts[letter] = null; cb(null, null); return; }
      freeDicts[letter] = obj || null;
      cb(null, freeDicts[letter]);
    });
  }

  /** FreeDict'teki Türkçe karşılıklar; yoksa null. */
  function freeDictTr(w, cb) {
    loadFreeDict(chunkOf(w), function (err, obj) {
      if (!obj) { cb(null, null); return; }
      var key = String(w).toLowerCase();
      var hit = hasOwn(obj, key) ? obj[key] : null;
      cb(null, (hit && hit.length) ? hit : null);
    });
  }

  /**
   * Maddenin hiç Türkçe karşılığı yoksa FreeDict'ten ekler.
   * Madde zaten Türkçe taşıyorsa DOKUNULMAZ (anlam etiketi olmadığı için).
   */
  function withFreeDict(e, cb) {
    var senses = e.s || [];
    for (var i = 0; i < senses.length; i++) {
      if (senses[i].tr && senses[i].tr.length) { cb(null, e); return; }
    }
    freeDictTr(e.w, function (err, tr) {
      if (!tr) { cb(null, e); return; }
      var c = copy(e);
      c.wtr = tr;
      cb(null, c);
    });
  }

  /* ------------------------------------------------------------ çekim soyma */

  function enStems(w) {
    var out = [];
    var low = w.toLowerCase();
    function push(s) {
      if (s.length >= 2 && s.toLowerCase() !== low && out.indexOf(s) < 0) out.push(s);
    }
    var tail;
    if (low.slice(-3) === 'ies') push(w.slice(0, -3) + 'y');
    if (low.slice(-3) === 'ied') push(w.slice(0, -3) + 'y');
    if (low.slice(-2) === 'es') { push(w.slice(0, -2)); push(w.slice(0, -1)); }
    if (low.slice(-1) === 's') push(w.slice(0, -1));
    if (low.slice(-3) === 'est') push(w.slice(0, -3));
    if (low.slice(-2) === 'ed') { push(w.slice(0, -2)); push(w.slice(0, -2) + 'e'); push(w.slice(0, -1)); }
    if (low.slice(-3) === 'ing') { push(w.slice(0, -3)); push(w.slice(0, -3) + 'e'); }
    if (low.slice(-2) === 'er') { push(w.slice(0, -2)); push(w.slice(0, -2) + 'e'); push(w.slice(0, -1)); }
    // çift ünsüz kırpma: running -> run, planned -> plan
    var dbl = low.match(/^(.*?)([bcdfglmnprt])\2(ed|ing)$/);
    if (dbl) push(w.slice(0, dbl[1].length) + dbl[2]);
    return out;
  }

  /* ----------------------------------------------------------------- lookup */

  /**
   * Tek kelimeyi getirir.
   * Dönen kayıt: sözlük maddesi ya da null.
   * Çekimli biçimden gövdeye düşüldüyse `via:'stem'`, `lemma` eklenir.
   */
  function lookup(word, dir, cb) {
    var w = String(word == null ? '' : word).replace(/^\s+|\s+$/g, '');
    if (!w) { cb(null, null); return; }

    findIn(dir, w, function (err, direct) {
      if (err) { cb(err); return; }
      if (direct) {
        if (dir === 'en-tr') withFreeDict(direct, cb);
        else cb(null, direct);
        return;
      }

      if (dir === 'en-tr') {
        var stems = enStems(w);
        var step = function (i) {
          if (i >= stems.length) {
            // Ana sözlükte hiç yok: yalnızca FreeDict'te olabilir.
            freeDictTr(w, function (e2, tr) {
              if (tr) cb(null, { w: w, pos: '', s: [], wtr: tr, via: 'freedict' });
              else cb(null, null);
            });
            return;
          }
          findIn(dir, stems[i], function (e3, hit) {
            if (e3) { cb(e3); return; }
            if (hit) {
              withFreeDict(copy(hit), function (e4, full) {
                full.via = 'stem';
                full.lemma = hit.w;
                cb(null, full);
              });
              return;
            }
            step(i + 1);
          });
        };
        step(0);
        return;
      }

      // TR → EN: Türkçe çekim eki fazlalığı için kısaltarak dene (en fazla 3 harf)
      var cut = 1;
      var cutStep = function () {
        if (cut > 3 || w.length - cut <= 2) { cb(null, null); return; }
        var stem = w.slice(0, w.length - cut);
        findIn(dir, stem, function (e5, hit) {
          if (e5) { cb(e5); return; }
          if (hit) {
            var c = copy(hit);
            c.via = 'stem';
            c.lemma = hit.w;
            cb(null, c);
            return;
          }
          cut++;
          cutStep();
        });
      };
      cutStep();
    });
  }

  function resetMemoryCache() {
    manifest = null;
    indexes = {};
    chunks = {};
    freeDicts = {};
  }

  root.LumenDict = {
    loadManifest: loadManifest,
    loadIndex: loadIndex,
    lookup: lookup,
    resetMemoryCache: resetMemoryCache
  };
})(typeof window !== 'undefined' ? window : this);

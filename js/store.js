/**
 * store.js — kalıcı depolama (localStorage, yoksa bellekte)
 *
 * Eski cihazlarda IndexedDB ve Promise yoktur; localStorage IE8'den beri
 * vardır. Gizli sekme / kota hatası gibi durumlarda yazma başarısız olursa
 * veri oturum boyunca bellekte tutulur — uygulama yine çalışır.
 *
 * Anahtarlar:
 *   lumen.theme      'auto' | 'light' | 'dark'
 *   lumen.direction  'en-tr' | 'tr-en'
 *   lumen.recent     JSON dizi (en yeni başta, en fazla 8)
 *   lumen.favorites  JSON dizi: { w, dir, pos, tr, at }
 *
 * Sözlük parçaları burada tutulmaz; modern tarayıcıda service worker'ın HTTP
 * önbelleği (lumen-data-*), eski tarayıcıda bellek önbelleği kullanılır.
 */
(function (root) {
  'use strict';

  var mem = {};

  function read(key) {
    if (Object.prototype.hasOwnProperty.call(mem, key)) return mem[key];
    try {
      var v = root.localStorage.getItem(key);
      if (v !== null) mem[key] = v;
      return v;
    } catch (e) { return null; }
  }

  function write(key, value) {
    mem[key] = value;
    try { root.localStorage.setItem(key, value); } catch (e) { /* bellekte kalır */ }
  }

  function readList(key) {
    var raw = read(key);
    if (!raw) return [];
    try {
      var v = JSON.parse(raw);
      return Object.prototype.toString.call(v) === '[object Array]' ? v : [];
    } catch (e) { return []; }
  }

  var DEFAULTS = { theme: 'dark', direction: 'en-tr' };
  var ALLOWED = { theme: ['auto', 'light', 'dark'], direction: ['en-tr', 'tr-en'] };

  function getSetting(key) {
    var v = read('lumen.' + key);
    if (v === null || ALLOWED[key].indexOf(v) < 0) return DEFAULTS[key];
    return v;
  }

  function setSetting(key, value) {
    write('lumen.' + key, String(value));
    return value;
  }

  /* ------------------------------------------------------------- geçmiş */

  function getRecent() { return readList('lumen.recent'); }

  function pushRecent(word) {
    var w = String(word == null ? '' : word).replace(/^\s+|\s+$/g, '');
    if (!w) return getRecent();
    var list = getRecent();
    var next = [w];
    for (var i = 0; i < list.length; i++) {
      if (list[i] !== w && next.length < 8) next.push(list[i]);
    }
    write('lumen.recent', JSON.stringify(next));
    return next;
  }

  function removeRecent(word) {
    var list = getRecent();
    var next = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] !== word) next.push(list[i]);
    }
    write('lumen.recent', JSON.stringify(next));
    return next;
  }

  function clearRecent() {
    write('lumen.recent', '[]');
    return [];
  }

  /* ------------------------------------------------------------ favoriler */

  function listFavorites() {
    var list = readList('lumen.favorites');
    list.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    return list;
  }

  /** Ekliyse çıkarır, çıktıysa ekler. Yeni durumu döndürür. */
  function toggleFavorite(entry) {
    var list = readList('lumen.favorites');
    var next = [];
    var found = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].w === entry.w && list[i].dir === entry.dir) { found = true; continue; }
      next.push(list[i]);
    }
    if (!found) {
      next.push({
        w: entry.w, dir: entry.dir, pos: entry.pos || '',
        tr: entry.tr || [], at: new Date().getTime()
      });
    }
    write('lumen.favorites', JSON.stringify(next));
    return !found;
  }

  function clearFavorites() {
    write('lumen.favorites', '[]');
  }

  root.LumenStore = {
    getSetting: getSetting,
    setSetting: setSetting,
    getRecent: getRecent,
    pushRecent: pushRecent,
    removeRecent: removeRecent,
    clearRecent: clearRecent,
    listFavorites: listFavorites,
    toggleFavorite: toggleFavorite,
    clearFavorites: clearFavorites
  };
})(typeof window !== 'undefined' ? window : this);

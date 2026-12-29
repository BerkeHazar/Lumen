/**
 * app.js — Lumen'ın çekirdeği (retro sürüm, ES5)
 *
 * Eski cihazlarda çalışması için:
 *   - modül yok, async/await yok, Promise yok, fetch yok, optional chaining yok
 *   - IndexedDB yok: ayarlar, favoriler ve geçmiş localStorage'da
 *   - service worker isteğe bağlı: yoksa uygulama çevrimiçi çalışır
 *
 * Yönlendirme: hash tabanlı.
 *   #/                 arama
 *   #/w/<kelime>       madde
 *   #/favorites        favoriler
 *   #/settings         ayarlar
 */
(function () {
  'use strict';

  var L = window.LumenDict;
  var Q = window.LumenSearch;
  var St = window.LumenStore;
  var Sp = window.LumenSpeech;

  /* ------------------------------------------------------------------ durum */

  var S = {
    route: { name: 'search', word: null },
    direction: 'en-tr',
    theme: 'dark',
    query: '',
    results: [],
    cursor: -1,
    entry: null,
    loading: false,
    favorites: [],
    favoritesQuery: '',
    recent: [],
    speaking: null,
    sayStage: null,
    counts: null,
    indexReadyDir: null,
    focusAfterRoute: false
  };

  /* ---------------------------------------------------------------- yardımcı */

  var TITLE = 'Lumen — Türkçe İngilizce sözlük';

  function $(id) { return document.getElementById(id); }

  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }

  function trLower(s) {
    return String(s == null ? '' : s).replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
  }

  /** HTML kaçışı. Sözlük verisi dış kaynaktan gelir; kaçış zorunlu. */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 44763 -> "44.763" (tr-TR binlik ayracı, yerel ayardan bağımsız). */
  function formatNum(n) {
    var s = String(Math.round(Number(n) || 0));
    var out = '';
    var c = 0;
    for (var i = s.length - 1; i >= 0; i--) {
      out = s.charAt(i) + out;
      c++;
      if (c % 3 === 0 && i > 0) out = '.' + out;
    }
    return out;
  }

  function canMatchMedia() {
    return typeof window.matchMedia === 'function';
  }

  function isCoarse() {
    if (!canMatchMedia()) return false;
    try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
  }

  var POS_TR = {
    noun: 'isim', verb: 'fiil', adj: 'sıfat', adv: 'zarf', prep: 'edat',
    conj: 'bağlaç', pron: 'zamir', interj: 'ünlem', num: 'sayı', det: 'belirteç',
    particle: 'ilgeç', phrase: 'deyim', abbrev: 'kısaltma', name: 'özel ad',
    prop: 'özel ad', suffix: 'ek', prefix: 'ön ek', symbol: 'simge', letter: 'harf'
  };
  function posTr(p) {
    var k = String(p || '').toLowerCase();
    return POS_TR[k] || p || '';
  }

  /**
   * Arama sonucunda eşleşen parçayı işaretler.
   * İndeks HAM kelime üzerinde hesaplanır; kaçış her parçaya ayrı uygulanır
   * (' → &#39; dönüşümü indeksleri kaydırmasın diye).
   */
  function mark(word, query) {
    var raw = String(word == null ? '' : word);
    var q = trim(query);
    if (!q) return esc(raw);
    var fw = Q.fold(raw);
    var fq = Q.fold(q);
    var i = fw.indexOf(fq);
    if (i < 0 || fw.length !== raw.length || fq.length !== q.length) return esc(raw);
    return esc(raw.slice(0, i))
      + '<mark>' + esc(raw.slice(i, i + q.length)) + '</mark>'
      + esc(raw.slice(i + q.length));
  }

  function outsideLinks(word, dir) {
    var lang = dir === 'en-tr' ? 'en' : 'tr';
    var tureng = dir === 'en-tr'
      ? 'https://tureng.com/tr/turkce-ingilizce/' + encodeURIComponent(word)
      : 'https://tureng.com/tr/ingilizce-turkce/' + encodeURIComponent(word);
    return '<p class="outside">'
      + '<a class="textbtn" href="' + esc(Sp.externalUrl(word, lang)) + '" target="_blank" rel="noopener">Wiktionary\'de aç</a> '
      + '<a class="textbtn" href="' + esc(tureng) + '" target="_blank" rel="noopener">Tureng\'de ara</a>'
      + '</p>';
  }

  function counts() {
    var c = S.counts;
    if (c && (c['en-tr'] || c['tr-en'])) {
      return { total: c['en-tr'] + c['tr-en'], en: c['en-tr'], tr: c['tr-en'] };
    }
    var n = Q.size ? Q.size() : 0;
    return {
      total: n,
      en: S.direction === 'en-tr' ? n : 0,
      tr: S.direction === 'tr-en' ? n : 0
    };
  }

  /* -------------------------------------------------------------------- tema */

  function applyTheme() {
    var t = S.theme === 'auto'
      ? ((canMatchMedia() && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light')
      : S.theme;
    document.documentElement.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#06110a' : '#efe6cf');
    // index.html ilk boyamadan önce buradan okur
    try { window.localStorage.setItem('lumen.theme', S.theme); } catch (e) { /* yok say */ }
  }

  function watchSystemTheme() {
    if (!canMatchMedia()) return;
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () { if (S.theme === 'auto') applyTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    } catch (e) { /* yok say */ }
  }

  /* ------------------------------------------------------------------ bildirim */

  var toastTimer = null;

  function toast(text, kind, word) {
    var host = $('toast');
    if (!host) return;
    var retry = kind === 'error' && word
      ? '<div class="acts">'
        + '<button class="textbtn" data-act="retry" data-word="' + esc(word) + '">Tekrar dene</button> '
        + '<a class="textbtn" href="' + esc(Sp.externalUrl(word, S.direction === 'tr-en' ? 'tr' : 'en')) + '" target="_blank" rel="noopener">Harici sözlükte aç</a>'
        + '</div>'
      : '';
    host.innerHTML = '<div class="notice' + (kind === 'error' ? ' error' : '') + '" role="alert">'
      + '<div class="t">' + esc(text) + retry + '</div></div>';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { host.innerHTML = ''; }, 8000);
  }

  function clearToast() {
    var host = $('toast');
    if (host) host.innerHTML = '';
    if (toastTimer) clearTimeout(toastTimer);
  }

  /* --------------------------------------------------------------- görünümler */

  function fieldHtml() {
    var dirLabel = S.direction === 'en-tr' ? 'İngilizce' : 'Türkçe';
    return '<table class="field"><tr>'
      + '<td class="fl" aria-hidden="true">ARA&gt;</td>'
      + '<td class="fi"><input id="q" name="q" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Kelime ara" placeholder="' + esc(dirLabel) + ' ara" value="' + esc(S.query) + '"></td>'
      + '<td class="fx"><button class="ibtn clr" data-act="clear" title="Aramayı temizle" aria-label="Aramayı temizle"' + (S.query ? '' : ' style="visibility:hidden"') + '>X</button></td>'
      + '</tr></table>';
  }

  function homeBlock() {
    var c = counts();
    var recent = S.recent || [];
    var n = Q.size ? Q.size() : 0;
    var html = '<div class="home">';
    html += '<pre class="boot">'
      + '+--------------------------------+\n'
      + '|  LUMEN SOZLUK TERMINALI  v2.0  |\n'
      + '|  EN&gt;TR / TR&gt;EN  cevrimdisi dostu |\n'
      + '+--------------------------------+'
      + '</pre>';
    if (c.total) {
      var parts = [];
      if (c.en) parts.push(formatNum(c.en) + ' EN &gt; TR');
      if (c.tr) parts.push(formatNum(c.tr) + ' TR &gt; EN');
      html += '<h3 class="home-count">' + formatNum(c.total) + '</h3>'
        + '<p class="home-sub">' + parts.join(' &middot; ') + '</p>';
    }
    if (n) {
      html += '<p class="home-random"><button class="textbtn" data-act="random">[ RASTGELE KELİME &gt; ]</button></p>';
    }
    if (recent.length) {
      html += '<h3 class="home-h">SON ARAMALAR</h3><ul class="results">';
      for (var i = 0; i < recent.length; i++) {
        var w = recent[i];
        html += '<li class="recent">'
          + '<button class="result plain" data-open="' + esc(w) + '"><span class="rw" aria-hidden="true">&gt;</span><span class="w">' + esc(w) + '</span></button>'
          + '<button class="recent-del" data-act="delrecent" data-word="' + esc(w) + '" title="Geçmişten sil" aria-label="' + esc(w) + ' kelimesini geçmişten sil">x</button>'
          + '</li>';
      }
      html += '</ul>';
    }
    return html + '</div>';
  }

  function emptyBlock(q) {
    var dirLabel = S.direction === 'en-tr' ? 'İngilizce' : 'Türkçe';
    return '<div class="empty">'
      + '<h3>Sonuç yok</h3>'
      + '<p>"' + esc(q) + '" için ' + esc(dirLabel) + ' sözlükte karşılık bulunamadı.</p>'
      + outsideLinks(q, S.direction)
      + '</div>';
  }

  function resultsBlock() {
    var q = S.query;
    if (S.loading) {
      return '<div class="sk">YÜKLENİYOR<span class="blink">_</span></div>';
    }
    if (!trim(q)) return homeBlock();
    if (!S.results.length) return emptyBlock(q) + '<div id="suggest"></div>';

    var html = '<div class="count">' + S.results.length + ' sonuç</div>'
      + '<ul class="results" role="listbox" aria-label="Arama sonuçları">';
    for (var i = 0; i < S.results.length; i++) {
      var r = S.results[i];
      var sel = i === S.cursor;
      html += '<li><button class="result' + (sel ? ' sel' : '') + '" role="option" aria-selected="' + (sel ? 'true' : 'false') + '"'
        + ' data-open="' + esc(r.w) + '" data-idx="' + i + '">'
        + '<span class="w">' + mark(r.w, q) + '</span>'
        + '<span class="pos">[' + esc(posTr(r.pos)) + ']</span>'
        + '<span class="tr">' + esc(r.tr) + '</span>'
        + '</button></li>';
    }
    return html + '</ul>';
  }

  function viewSearch() {
    return fieldHtml() + '<div id="results-host">' + resultsBlock() + '</div>';
  }

  function renderSuggest(q) {
    var host = $('suggest');
    if (!host) return;
    var sug = Q.suggest(q, 6);
    if (!sug.length) return;
    var words = '';
    for (var i = 0; i < sug.length; i++) {
      words += '<button class="textbtn" data-open="' + esc(sug[i].w) + '">' + esc(sug[i].w) + '</button> ';
    }
    host.innerHTML = '<div class="notice"><div class="t"><b>Şunu mu demek istedin?</b>'
      + '<div class="words">' + words + '</div></div></div>';
  }

  function updateResultsHost() {
    var host = $('results-host');
    if (!host) return;
    host.innerHTML = resultsBlock();
    if (trim(S.query) && !S.results.length && !S.loading) renderSuggest(S.query);
  }

  function viewEntry() {
    if (S.loading) {
      return '<div class="sk">YÜKLENİYOR<span class="blink">_</span></div>';
    }
    var e = S.entry;
    if (!e) {
      return '<div class="empty">'
        + '<h3>Kelime bulunamadı</h3>'
        + '<p>Bu madde sözlükte yok. Yazımı kontrol edebilir ya da aramaya dönebilirsin.</p>'
        + outsideLinks(S.route.word || '', S.direction)
        + '</div>';
    }

    var enTr = S.direction === 'en-tr';
    var fav = false;
    for (var fi = 0; fi < S.favorites.length; fi++) {
      if (S.favorites[fi].w === e.w && S.favorites[fi].dir === S.direction) { fav = true; break; }
    }
    var busy = S.speaking === e.w;

    var ipas = [];
    var rawIpa = e.ipa || [];
    for (var ii = 0; ii < rawIpa.length; ii++) {
      if (rawIpa[ii] && rawIpa[ii].v) ipas.push(rawIpa[ii].v);
    }
    var syl = (e.syl || []).join('·');
    var hasAudio = Sp.canPlay(e.aud);

    var sayBtn = hasAudio
      ? '<button class="say" data-act="say" data-word="' + esc(e.w) + '" aria-label="Telaffuz et">'
        + (busy && S.sayStage === 'playing' ? '&gt;&gt; Çalıyor' : '(&gt;) Dinle') + '</button>'
      : '';

    var srcLang = enTr ? 'İngilizce' : 'Türkçe';
    var dstLang = enTr ? 'Türkçe' : 'İngilizce';
    var dirLabel = srcLang + ' → ' + dstLang;

    /* ---- Türkçe karşılıklar (tek satırda bir anlam) ---- */
    var trRows = '';
    var seenTr = {};
    var trItemCount = 0;
    var senses = e.s || [];
    for (var si = 0; si < senses.length; si++) {
      var s = senses[si];
      var list = s.tr || [];
      var fresh = [];
      for (var ti = 0; ti < list.length; ti++) {
        var t = trim(list[ti]);
        var tKey = trLower(t);
        if (!t || Object.prototype.hasOwnProperty.call(seenTr, tKey)) continue;
        seenTr[tKey] = true;
        fresh.push(t);
      }
      if (!fresh.length) continue;
      trItemCount += fresh.length;
      var trSpans = '';
      for (var fj = 0; fj < fresh.length; fj++) {
        if (fj) trSpans += '<span class="sep">·</span>';
        trSpans += '<span class="tr">' + esc(fresh[fj]) + '</span>';
      }
      trRows += '<li class="row"><span class="k">' + esc(posTr(s.pos)) + '</span>'
        + '<span class="trs">' + trSpans + '</span></li>';
    }

    var wtrFresh = [];
    var wtrRaw = e.wtr || [];
    for (var wi = 0; wi < wtrRaw.length; wi++) {
      var wt = trim(wtrRaw[wi]);
      if (wt && !Object.prototype.hasOwnProperty.call(seenTr, trLower(wt))) wtrFresh.push(wt);
    }

    var trPanel = (trRows || wtrFresh.length)
      ? '<section class="panel">'
        + '<h2 class="panel-h"><span>' + srcLang + ' <i>&gt;</i> ' + dstLang + '</span>'
        + '<em>' + (trItemCount + wtrFresh.length) + ' karşılık</em></h2>'
        + (trRows ? '<ol class="rows">' + trRows + '</ol>' : '')
        + (wtrFresh.length
          ? '<div class="wtr-group">'
            + '<ol class="rows"><li class="row"><span class="k">2. kaynak</span><span class="trs">'
            + (function () {
              var out = '';
              for (var k = 0; k < wtrFresh.length; k++) {
                if (k) out += '<span class="sep">·</span>';
                out += '<span class="tr">' + esc(wtrFresh[k]) + '</span>';
              }
              return out;
            })()
            + '</span></li></ol>'
            + (trRows ? '<p class="srcnote">FreeDict kaynağından gelir; maddenin bütün anlamlarını kapsamayabilir.</p>' : '')
            + '</div>'
          : '')
        + '</section>'
      : '';

    /* ---- tanımlar ---- */
    var defRows = '';
    var defCount = 0;
    for (var di = 0; di < senses.length; di++) {
      var ds = senses[di];
      var def = enTr ? (ds.def || '') : ((ds.en && ds.en[0]) || '');
      if (!def) continue;
      defCount++;
      var ex = (ds.ex && ds.ex[0]) || '';
      defRows += '<li class="row"><span class="k">' + esc(posTr(ds.pos)) + '</span>'
        + '<span class="c-src"><span class="def">' + esc(def) + '</span>'
        + (ex ? '<span class="ex">' + esc(ex) + '</span>' : '')
        + '</span></li>';
    }

    var defPanel = defRows
      ? '<section class="panel">'
        + '<h2 class="panel-h"><span>İngilizce tanımları</span><em>' + defCount + ' anlam</em></h2>'
        + '<ol class="rows">' + defRows + '</ol>'
        + '</section>'
      : '';

    /* ---- yan panel ---- */
    var head = trLower(e.w);

    function relWords(list) {
      var out = [];
      var seen = {};
      var src = list || [];
      for (var i = 0; i < src.length; i++) {
        var w = src[i];
        if (!w) continue;
        var low = trLower(w);
        if (low === head || Object.prototype.hasOwnProperty.call(seen, low)) continue;
        seen[low] = true;
        out.push(w);
      }
      return out;
    }

    function wlinks(list) {
      var items = relWords(list);
      var out = '';
      for (var i = 0; i < items.length; i++) {
        if (i) out += '<span class="cm">, </span>';
        out += '<button class="wlink" data-open="' + esc(items[i]) + '">' + esc(items[i]) + '</button>';
      }
      return out;
    }

    function sidePanel(title, body) {
      return body ? '<section class="sp"><h3>' + title + '</h3><div class="sp-b">' + body + '</div></section>' : '';
    }

    var side = '';
    side += sidePanel('Heceleme', (e.syl || []).length > 1 ? '<span class="mono">' + esc(syl) + '</span>' : '');
    side += sidePanel('Telaffuz', ipas.length
      ? (function () {
        var out = '';
        for (var p = 0; p < ipas.length; p++) out += '<span class="ipa">/' + esc(ipas[p]) + '/</span> ';
        return out;
      })()
      : '');
    side += sidePanel('Eş anlamlılar', wlinks(e.syn));
    side += sidePanel('Zıt anlamlılar', wlinks(e.ant));
    side += sidePanel('İlgili terimler', wlinks(e.rel));
    side += sidePanel('Türevler', wlinks(e.der));

    var etyBlock = e.ety
      ? '<section class="ety"><h3>Etimoloji</h3><p>' + esc(e.ety) + '</p></section>'
      : '';

    var stemNote = e.via === 'stem' && e.lemma
      ? '<p class="stemnote">"' + esc(S.route.word || '') + '" çekimli biçim — <b>' + esc(e.lemma) + '</b> maddesi gösteriliyor.</p>'
      : '';

    var body = trPanel + defPanel || '<p class="none-pad">Bu madde için tanım yok.</p>';

    return '<div class="entry">'
      + '<div class="entry-head">'
      + '<div class="entry-actions"><button class="ibtn favbtn" data-act="fav" data-word="' + esc(e.w) + '" aria-pressed="' + (fav ? 'true' : 'false') + '" title="' + (fav ? 'Favoriden çıkar' : 'Favoriye ekle') + '" aria-label="' + (fav ? 'Favoriden çıkar' : 'Favoriye ekle') + '">' + (fav ? '★' : '☆') + '</button></div>'
      + '<h1>' + esc(e.w) + '</h1>'
      + '<div class="entry-meta">'
      + '<span class="dirchip">' + dirLabel + '</span>'
      + (ipas.length ? '<span class="ipa">/' + esc(ipas[0]) + '/</span>' : '')
      + (syl ? '<span class="syl">' + esc(syl) + '</span>' : '')
      + sayBtn
      + '</div>'
      + '</div>'
      + stemNote
      + '<div class="entry-grid">'
      + '<div class="col-main">' + body + '</div>'
      + '<aside class="col-side">' + side + '</aside>'
      + '</div>'
      + etyBlock
      + '<p class="hintbar"><span>[Esc] aramaya dön</span> <span>[←] geri</span></p>'
      + '</div>';
  }

  function favListHtml() {
    var q = S.favoritesQuery;
    var list = [];
    for (var i = 0; i < S.favorites.length; i++) {
      var f = S.favorites[i];
      if (!q || Q.fold(f.w).indexOf(Q.fold(q)) >= 0) list.push(f);
    }
    if (!S.favorites.length) {
      return '<div class="empty"><h3>Henüz favori yok</h3>'
        + '<p>Bir maddeyi açıp yıldıza dokunduğunda buraya eklenir.</p></div>';
    }
    if (!list.length) {
      return '<div class="empty"><h3>Eşleşme yok</h3>'
        + '<p>Favorilerin içinde "' + esc(q) + '" bulunamadı.</p></div>';
    }
    var html = '<ul class="results">';
    for (var j = 0; j < list.length; j++) {
      var row = list[j];
      var trs = (row.tr || []).slice(0, 3);
      var trText = '';
      for (var k = 0; k < trs.length; k++) trText += (k ? ', ' : '') + trs[k];
      html += '<li><button class="result" data-open="' + esc(row.w) + '" data-dir="' + esc(row.dir) + '">'
        + '<span class="w">' + mark(row.w, q) + '</span>'
        + '<span class="pos">[' + esc(posTr(row.pos)) + ']</span>'
        + '<span class="tr">' + esc(trText) + '</span>'
        + '</button></li>';
    }
    return html + '</ul>';
  }

  function viewFavorites() {
    var q = S.favoritesQuery;
    return '<table class="field"><tr>'
      + '<td class="fl" aria-hidden="true">FAV&gt;</td>'
      + '<td class="fi"><input id="fq" type="search" autocomplete="off" spellcheck="false" aria-label="Favorilerde ara" placeholder="Favorilerde ara" value="' + esc(q) + '"></td>'
      + (S.favorites.length ? '<td class="fx"><span class="count">' + S.favorites.length + ' kelime</span></td>' : '')
      + '</tr></table>'
      + '<div id="fav-host">' + favListHtml() + '</div>';
  }

  function viewSettings() {
    var dirLabel = S.direction === 'en-tr' ? 'İngilizce → Türkçe' : 'Türkçe → İngilizce';

    function seg(name, opts, current) {
      var out = '<div class="seg">';
      for (var i = 0; i < opts.length; i++) {
        out += '<button data-set="' + name + '" data-val="' + opts[i][0] + '" aria-pressed="' + (current === opts[i][0] ? 'true' : 'false') + '"'
          + (current === opts[i][0] ? ' class="on"' : '') + '>' + opts[i][1] + '</button>';
      }
      return out + '</div>';
    }

    return '<div class="settings">'
      + '<h1 class="page-title">Ayarlar</h1>'

      + '<div class="set-group"><h2>Görünüm</h2>'
      + '<div class="set-row"><div class="info"><div class="lbl">Tema</div><div class="hint">Koyu = yeşil ekran, Açık = kâğıt</div></div>'
      + '<div class="ctl">' + seg('theme', [['auto', 'Sistem'], ['light', 'Açık'], ['dark', 'Koyu']], S.theme) + '</div></div>'
      + '</div>'

      + '<div class="set-group"><h2>Arama yönü</h2>'
      + '<div class="set-row"><div class="info"><div class="lbl">Varsayılan yön</div><div class="hint">' + esc(dirLabel) + '</div></div>'
      + '<div class="ctl">' + seg('direction', [['en-tr', 'EN → TR'], ['tr-en', 'TR → EN']], S.direction) + '</div></div>'
      + '</div>'

      + '<div class="set-group"><h2>Telaffuz</h2>'
      + '<div class="set-row"><div class="info"><div class="lbl">Ses kaynağı</div><div class="hint">Maddenin Wikimedia kaydı; yoksa tarayıcı sesi</div></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Tarayıcı sesi</div><div class="hint">' + (Sp.canSpeak ? 'Destekleniyor' : 'Bu tarayıcı desteklemiyor') + '</div></div></div>'
      + '</div>'

      + '<div class="set-group"><h2>Depolama</h2>'
      + '<div class="set-row"><div class="info"><div class="lbl">Çevrimdışı kopya</div><div class="hint" id="cacheinfo">Hesaplanıyor…</div></div>'
      + '<div class="ctl"><button class="textbtn" data-act="clearcache">Temizle</button></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Favoriler</div><div class="hint">' + S.favorites.length + ' kelime kayıtlı</div></div>'
      + '<div class="ctl"><button class="textbtn" data-act="clearfav">Hepsini sil</button></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Son aramalar</div><div class="hint">'
      + ((S.recent || []).length ? S.recent.length + ' kelime' : 'Kayıt yok') + '</div></div>'
      + '<div class="ctl"><button class="textbtn" data-act="clearrecent">Temizle</button></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Cihazda saklama</div><div class="hint">Ayarlar, favoriler ve son aramalar bu cihazda tutulur (localStorage). Eski cihazlarda sözlük her açılışta internetten gelir.</div></div></div>'
      + '</div>'

      + '<div class="set-group"><h2>Kısayollar</h2>'
      + '<div class="set-row"><div class="info"><div class="lbl">Aramaya odaklan</div></div><div class="ctl"><kbd>/</kbd> <kbd>Ctrl+K</kbd></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Sonuçlar arasında gez</div></div><div class="ctl"><kbd>↑</kbd> <kbd>↓</kbd></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Seçili sonucu aç</div></div><div class="ctl"><kbd>Enter</kbd></div></div>'
      + '<div class="set-row"><div class="info"><div class="lbl">Geri dön</div></div><div class="ctl"><kbd>Esc</kbd></div></div>'
      + '</div>'

      + '<div class="set-group"><h2>Hakkında</h2>'
      + '<p class="about">Sözlük verisi <a href="https://en.wiktionary.org" target="_blank" rel="noopener">Wiktionary</a>\'den türetilmiştir, '
      + '<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a> lisansı altındadır. '
      + 'Türkçe karşılıkların bir bölümü <a href="https://github.com/freedict/fd-dictionaries" target="_blank" rel="noopener">FreeDict eng-tur</a>\'den gelir, GPL-2.0+ lisansı altındadır. '
      + 'Ses kayıtları <a href="https://commons.wikimedia.org" target="_blank" rel="noopener">Wikimedia Commons</a>\'tan gelir.</p>'
      + '<p class="about about-links"><a href="https://github.com/BerkeHazar/Lumen" target="_blank" rel="noopener">Kaynak kodu</a> · MIT lisansı</p>'
      + '</div>'
      + '</div>';
  }

  /* ------------------------------------------------------------------ kabuk */

  function viewShell() {
    var r = S.route;
    var back = r.name !== 'search';
    var dirA = S.direction === 'en-tr';

    return '<div class="topbar">'
      + (back ? '<button class="ibtn" data-act="back" title="Geri" aria-label="Geri">&lt;</button>' : '')
      + '<button class="brand" data-act="home" title="Ana sayfa" aria-label="Ana sayfa">LUMEN</button>'
      + (r.name === 'search'
        ? '<button class="dir" data-act="flip" title="Arama yönünü değiştir" aria-label="Arama yönünü değiştir">' + (dirA ? 'EN&gt;TR' : 'TR&gt;EN') + ' <span class="swap">&#8644;</span></button>'
        : '')
      + '<span class="tb-right">'
      + '<button class="ibtn" data-route="favorites" title="Favoriler" aria-label="Favoriler">F</button>'
      + '<a class="ibtn" href="https://github.com/BerkeHazar/Lumen" target="_blank" rel="noopener" title="GitHub deposu" aria-label="GitHub deposu">G</a>'
      + '<button class="ibtn" data-route="settings" title="Ayarlar" aria-label="Ayarlar">A</button>'
      + '<button class="ibtn" data-act="theme" title="Temayı değiştir" aria-label="Temayı değiştir">T</button>'
      + '</span>'
      + '</div>';
  }

  function currentView() {
    switch (S.route.name) {
      case 'entry': return viewEntry();
      case 'favorites': return viewFavorites();
      case 'settings': return viewSettings();
      default: return viewSearch();
    }
  }

  function bindInputs() {
    var q = $('q');
    if (q) q.oninput = onInput;
    var fq = $('fq');
    if (fq) fq.oninput = onInput;
  }

  function renderView() {
    var view = $('view');
    if (!view) return;

    var active = document.activeElement;
    var wasInput = active && (active.id === 'q' || active.id === 'fq');
    var which = wasInput ? active.id : null;
    var caret = null;
    if (wasInput) {
      try { caret = active.selectionStart; } catch (e) { /* yok say */ }
    }

    view.innerHTML = currentView();
    var app = $('app');
    if (app) app.className = 'app' + (S.route.name === 'entry' ? ' wide' : '');
    bindInputs();

    // Odak ve imleç konumunu koru
    if (wasInput && which) {
      var el = $(which);
      if (el) {
        try {
          el.focus();
          if (caret != null) el.setSelectionRange(caret, caret);
        } catch (e2) { /* yok say */ }
      }
    }
  }

  function renderShell() {
    var top = $('top');
    if (top) top.innerHTML = viewShell();
  }

  /* ---------------------------------------------------------------- yönlendirme */

  function parseHash() {
    var h = String(location.hash || '').replace(/^#\/?/, '');
    if (!h) return { name: 'search', word: null };
    if (h === 'favorites') return { name: 'favorites', word: null };
    if (h === 'settings') return { name: 'settings', word: null };
    if (h.indexOf('w/') === 0) {
      var word = h.slice(2);
      try { word = decodeURIComponent(word); } catch (e) { /* ham kalsın */ }
      return { name: 'entry', word: word };
    }
    return { name: 'search', word: null };
  }

  var navDepth = 0;

  function go(hash, replace) {
    if (replace) {
      location.replace(hash);
    } else {
      navDepth++;
      location.hash = hash;
    }
  }

  if (window.addEventListener) {
    window.addEventListener('popstate', function () { if (navDepth > 0) navDepth--; });
  }

  function goBack() {
    if (navDepth > 0) history.back();
    else go('#/', true);
  }

  function route() {
    var prev = S.route;
    S.route = parseHash();
    if (sayTimer) { clearTimeout(sayTimer); sayTimer = null; }
    Sp.stop();
    S.speaking = null;
    S.sayStage = null;
    clearToast();

    var changed = prev.name !== S.route.name || prev.word !== S.route.word;
    if (changed && window.scrollTo) window.scrollTo(0, 0);

    document.title = TITLE;
    renderShell();

    if (S.route.name === 'entry') {
      openEntry(S.route.word);
      return;
    }

    if (S.route.name === 'favorites') {
      S.favorites = St.listFavorites();
      S.favoritesQuery = '';
    }
    if (S.route.name === 'settings') {
      S.favorites = St.listFavorites();
    }

    S.loading = false;
    renderView();

    if (S.route.name === 'settings') refreshCacheInfo();

    if (S.route.name === 'search') {
      var q = $('q');
      if (q && !isCoarse() && (S.focusAfterRoute || changed || !q.value)) {
        try { q.focus(); } catch (e) { /* yok say */ }
      }
    }
    S.focusAfterRoute = false;
  }

  /* ------------------------------------------------------------------ arama */

  var indexLoad = { dir: null, waiters: [] };

  function ensureIndex(cb) {
    var dir = S.direction;
    if (S.indexReadyDir === dir && Q.isReady()) { cb(null); return; }
    if (indexLoad.dir === dir) { if (cb) indexLoad.waiters.push(cb); return; }
    indexLoad.dir = dir;
    indexLoad.waiters = cb ? [cb] : [];
    L.loadIndex(dir, function (err, rows) {
      if (indexLoad.dir !== dir) return; // yön bu arada değiştiyse eski yanıtı yok say
      var waiters = indexLoad.waiters;
      indexLoad = { dir: null, waiters: [] };
      if (!err) {
        Q.reset();
        Q.build(rows);
        S.indexReadyDir = dir;
      }
      for (var i = 0; i < waiters.length; i++) waiters[i](err);
      if (!err && S.route.name === 'search' && !trim(S.query)) updateResultsHost();
    });
  }

  function updateSearch() {
    var q = S.query;
    var clr = document.querySelector('[data-act="clear"]');
    if (clr) clr.style.visibility = q ? 'visible' : 'hidden';

    if (!trim(q)) {
      S.results = [];
      S.loading = false;
      updateResultsHost();
      return;
    }

    if (S.indexReadyDir !== S.direction || !Q.isReady()) {
      S.loading = true;
      updateResultsHost();
      ensureIndex(function (err) {
        S.loading = false;
        if (err) {
          S.results = [];
          updateResultsHost();
          toast(err.message || 'Sözlük yüklenemedi.');
          return;
        }
        S.results = Q.search(S.query, 30);
        updateResultsHost();
      });
      return;
    }

    S.results = Q.search(q, 30);
    updateResultsHost();
  }

  /* ------------------------------------------------------------------ madde */

  function openEntry(word) {
    if (!word) return;
    S.loading = true;
    S.entry = null;
    S.cursor = -1;
    if (S.route.name !== 'entry') S.route = { name: 'entry', word: word };
    renderView();

    L.lookup(word, S.direction, function (err, e) {
      if (S.route.name !== 'entry' || S.route.word !== word) return;
      if (err) {
        S.loading = false;
        S.entry = null;
        renderView();
        toast(err.message || 'Kelime yüklenemedi.');
        return;
      }
      S.loading = false;
      S.entry = e || null;
      S.favorites = St.listFavorites();
      renderView();
      if (e) {
        S.recent = St.pushRecent(word);
        document.title = e.w + ' — Lumen';
      } else {
        document.title = TITLE;
      }
    });
  }

  function goEntry(word) {
    if (!word) return;
    var target = '#/w/' + encodeURIComponent(word);
    if (location.hash === target && S.route.name === 'entry' && S.route.word === word) {
      openEntry(word);
    } else {
      go(target);
    }
  }

  /* ------------------------------------------------------------------ telaffuz */

  var sayTimer = null;

  function doSay(word) {
    if (sayTimer) { clearTimeout(sayTimer); sayTimer = null; }
    if (S.speaking === word && S.sayStage === 'playing') {
      Sp.stop();
      S.speaking = null;
      S.sayStage = null;
      renderView();
      return;
    }
    clearToast();
    S.speaking = word;
    S.sayStage = 'loading';
    renderView();

    var lang = S.direction === 'en-tr' ? 'en' : 'tr';
    var own = (S.entry && S.entry.w === word) ? S.entry.aud : null;

    Sp.say(word, lang, own, function (res) {
      if (S.speaking !== word) return;
      if (res && res.ok) {
        S.sayStage = 'playing';
        renderView();
        sayTimer = setTimeout(function () {
          sayTimer = null;
          if (S.speaking === word) {
            S.speaking = null;
            S.sayStage = null;
            renderView();
          }
        }, 2600);
      } else {
        S.speaking = null;
        S.sayStage = null;
        renderView();
        toast((res && res.text) || 'Telaffuz çalınamadı.', 'error', word);
      }
    });
  }

  /* ------------------------------------------------------------------ ayarlar */

  function setTheme(v) {
    S.theme = St.setSetting('theme', v);
    applyTheme();
    renderView();
  }

  function setDirection(v, cb) {
    if (v !== 'en-tr' && v !== 'tr-en') { if (cb) cb(); return; }
    if (v !== S.direction) {
      S.direction = St.setSetting('direction', v);
      S.results = [];
      S.query = '';
      S.cursor = -1;
      S.entry = null;
      S.loading = false;
      S.indexReadyDir = null;
      Q.reset();
      renderShell();
      if (S.route.name === 'entry') {
        go('#/');
      } else {
        renderView();
      }
      ensureIndex(function () { /* arka planda hazırla */ });
    }
    if (cb) cb();
  }

  function removeCachePrefixes(cb) {
    if (!(window.caches && window.caches.keys)) { cb(); return; }
    try {
      window.caches.keys().then(function (names) {
        var jobs = [];
        for (var i = 0; i < names.length; i++) {
          if (names[i].indexOf('lumen-data-') === 0) jobs.push(window.caches['delete'](names[i]));
        }
        return Promise.all(jobs);
      }).then(function () { cb(); }, function () { cb(); });
    } catch (e) { cb(); }
  }

  function clearServiceWorkerData(cb) {
    if (!(navigator.serviceWorker && navigator.serviceWorker.getRegistration)) { cb(); return; }
    try {
      navigator.serviceWorker.getRegistration().then(function (reg) {
        try {
          if (reg && reg.active) reg.active.postMessage({ type: 'clear-data-cache' });
        } catch (e2) { /* yok say */ }
        cb();
      }, cb);
    } catch (e) { cb(); }
  }

  function clearOfflineCopy(cb) {
    L.resetMemoryCache();
    S.indexReadyDir = null;
    Q.reset();
    var left = 2;
    function done() {
      left--;
      if (left <= 0) cb();
    }
    clearServiceWorkerData(done);
    removeCachePrefixes(done);
  }

  function refreshCacheInfo() {
    var el = $('cacheinfo');
    if (!el) return;
    if (!(window.caches && window.caches.keys)) {
      el.textContent = 'Bu tarayıcı çevrimdışı kopyayı desteklemiyor; sözlük her açılışta internetten gelir.';
      return;
    }
    try {
      window.caches.keys().then(function (names) {
        var data = null;
        for (var i = 0; i < names.length; i++) {
          if (names[i].indexOf('lumen-data-') === 0) data = names[i];
        }
        if (!data) { el.textContent = 'Henüz çevrimdışı kopya yok'; return; }
        return window.caches.open(data).then(function (c) { return c.keys(); });
      }).then(function (keys) {
        if (!keys) return;
        el.textContent = keys.length + ' parça tarayıcı önbelleğinde';
      })['catch'](function () { el.textContent = 'Hesaplanamadı'; });
    } catch (e) { el.textContent = 'Hesaplanamadı'; }
  }

  /* ------------------------------------------------------------------ olaylar */

  function attr(el, name) { return el.getAttribute ? el.getAttribute(name) : null; }

  function findTarget(el, app) {
    while (el && el !== app && el !== document) {
      if (attr(el, 'data-act') || attr(el, 'data-open') || attr(el, 'data-route') || attr(el, 'data-set')) return el;
      el = el.parentNode;
    }
    return null;
  }

  function onClick(ev) {
    ev = ev || window.event;
    var app = $('app');
    var t = findTarget(ev.target || ev.srcElement, app);
    if (!t) return;

    var set = attr(t, 'data-set');
    if (set) {
      var val = attr(t, 'data-val');
      if (set === 'theme') setTheme(val);
      if (set === 'direction') setDirection(val);
      return;
    }

    var routeName = attr(t, 'data-route');
    if (routeName) {
      go('#/' + routeName);
      return;
    }

    var open = attr(t, 'data-open');
    if (open) {
      var wantDir = attr(t, 'data-dir');
      if (wantDir && wantDir !== S.direction) {
        setDirection(wantDir);
      }
      goEntry(open);
      return;
    }

    var act = attr(t, 'data-act');
    if (!act) return;

    switch (act) {
      case 'home':
        if (S.route.name === 'search') {
          var qh = $('q');
          if (qh) { try { qh.focus(); } catch (e) { /* yok say */ } }
        } else {
          S.focusAfterRoute = true;
          go('#/');
        }
        break;

      case 'back':
        goBack();
        break;

      case 'clear': {
        S.query = '';
        S.results = [];
        S.cursor = -1;
        var qc = $('q');
        if (qc) qc.value = '';
        updateSearch();
        if (qc) { try { qc.focus(); } catch (e) { /* yok say */ } }
        break;
      }

      case 'random': {
        var w = Q.random ? Q.random() : null;
        if (w) goEntry(w);
        break;
      }

      case 'delrecent':
        S.recent = St.removeRecent(attr(t, 'data-word'));
        updateResultsHost();
        var qd = $('q');
        if (qd) { try { qd.focus(); } catch (e) { /* yok say */ } }
        break;

      case 'flip':
        setDirection(S.direction === 'en-tr' ? 'tr-en' : 'en-tr');
        break;

      case 'theme': {
        var order = ['auto', 'light', 'dark'];
        var idx = order.indexOf(S.theme);
        setTheme(order[(idx + 1) % order.length]);
        break;
      }

      case 'say':
      case 'retry':
        doSay(attr(t, 'data-word'));
        break;

      case 'fav': {
        var e = S.entry;
        if (!e) break;
        var on = St.toggleFavorite({
          w: e.w,
          dir: S.direction,
          pos: (e.s && e.s[0] && e.s[0].pos) || '',
          tr: (e.s && e.s[0] && e.s[0].tr) || []
        });
        S.favorites = St.listFavorites();
        renderView();
        toast(on ? '"' + e.w + '" favorilere eklendi.' : '"' + e.w + '" favorilerden çıkarıldı.', 'ok');
        break;
      }

      case 'clearcache':
        clearOfflineCopy(function () {
          refreshCacheInfo();
          toast('Çevrimdışı kopya silindi.', 'ok');
        });
        break;

      case 'clearfav':
        St.clearFavorites();
        S.favorites = [];
        renderView();
        toast('Favoriler silindi.', 'ok');
        break;

      case 'clearrecent':
        S.recent = St.clearRecent();
        renderView();
        toast('Son aramalar silindi.', 'ok');
        break;
    }
  }

  function onInput(ev) {
    ev = ev || window.event;
    var el = ev.target || ev.srcElement;
    if (!el || !el.id) return;

    if (el.id === 'q') {
      S.query = el.value;
      S.cursor = -1;
      updateSearch();
      return;
    }
    if (el.id === 'fq') {
      S.favoritesQuery = el.value;
      var host = $('fav-host');
      if (host) host.innerHTML = favListHtml();
    }
  }

  function keyName(ev) {
    if (ev.key) {
      if (ev.key === 'Esc') return 'Escape';
      return ev.key;
    }
    var k = ev.keyCode || ev.which;
    if (k === 27) return 'Escape';
    if (k === 13) return 'Enter';
    if (k === 38) return 'ArrowUp';
    if (k === 40) return 'ArrowDown';
    if (k === 37) return 'ArrowLeft';
    if (k === 8) return 'Backspace';
    if (k === 191) return '/';
    if (k === 75) return 'k';
    return '';
  }

  function scrollResultIntoView(el) {
    if (!el || !el.getBoundingClientRect) return;
    try {
      var r = el.getBoundingClientRect();
      var vh = window.innerHeight || document.documentElement.clientHeight;
      var y = window.pageYOffset || document.documentElement.scrollTop || 0;
      if (r.top < 0) window.scrollTo(0, y + r.top - 8);
      else if (r.bottom > vh) window.scrollTo(0, y + r.bottom - vh + 8);
    } catch (e) { /* yok say */ }
  }

  function onKey(ev) {
    ev = ev || window.event;
    var target = ev.target || ev.srcElement;
    var tag = String((target && target.tagName) || '').toLowerCase();
    var typing = tag === 'input' || tag === 'textarea';
    var key = keyName(ev);

    /* aramaya odakla */
    if (!typing && (key === '/' || ((ev.metaKey || ev.ctrlKey) && String(key).toLowerCase() === 'k'))) {
      if (ev.preventDefault) ev.preventDefault();
      if (S.route.name !== 'search') {
        S.focusAfterRoute = true;
        go('#/');
      }
      setTimeout(function () {
        var qf = $('q');
        if (qf) { try { qf.focus(); } catch (e) { /* yok say */ } }
      }, 30);
      return;
    }

    if (key === 'Escape') {
      if (typing && target.value) {
        target.value = '';
        onInput({ target: target });
        return;
      }
      if (S.route.name !== 'search') { goBack(); return; }
      if (S.speaking) {
        Sp.stop();
        S.speaking = null;
        S.sayStage = null;
        renderView();
      }
      return;
    }

    if (!typing && S.route.name !== 'search' && (key === 'ArrowLeft' || key === 'Backspace')) {
      if (ev.preventDefault) ev.preventDefault();
      goBack();
      return;
    }

    if (S.route.name !== 'search') return;
    if (!S.results.length) return;

    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (ev.preventDefault) ev.preventDefault();
      var n = S.results.length;
      S.cursor = key === 'ArrowDown'
        ? (S.cursor + 1) % n
        : (S.cursor - 1 + n) % n;
      updateResultsHost();
      var selEl = document.querySelector('.result[data-idx="' + S.cursor + '"]');
      scrollResultIntoView(selEl);
      return;
    }

    if (key === 'Enter') {
      if (ev.preventDefault) ev.preventDefault();
      var pick = S.cursor >= 0 ? S.results[S.cursor] : S.results[0];
      if (pick) goEntry(pick.w);
    }
  }

  /* ------------------------------------------------------------------ başlat */

  function loadCounts() {
    L.loadManifest(function (err, m) {
      if (err || !m) return;
      var dirs = m.dirs || {};
      S.counts = {
        'en-tr': (dirs['en-tr'] && dirs['en-tr'].count) || 0,
        'tr-en': (dirs['tr-en'] && dirs['tr-en'].count) || 0
      };
      if (S.route.name === 'search' && !trim(S.query)) updateResultsHost();
    });
  }

  function boot() {
    var app = $('app');
    if (!app) return;
    app.innerHTML = '<div id="top"></div>'
      + '<div class="main" id="view"></div>'
      + '<div id="toast"></div>'
      + '<div class="statusbar">LUMEN v2.0 &middot; MIT &middot; [Ctrl+K] ara &middot; [Esc] geri</div>';

    S.theme = St.getSetting('theme');
    S.direction = St.getSetting('direction');
    S.recent = St.getRecent();
    applyTheme();
    watchSystemTheme();

    app.onclick = onClick;
    document.onkeydown = onKey;
    if (window.addEventListener) window.addEventListener('hashchange', route);

    route();
    loadCounts();
    ensureIndex(function () { /* dizini arka planda hazırla */ });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

})();

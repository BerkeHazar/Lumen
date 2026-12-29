/**
 * speech.js — telaffuz (ES5, sessiz yedek YOK)
 *
 * Sıra:
 *   1. Maddenin kendi taşıdığı Wikimedia ses adresi (Kaikki verisi, mp3)
 *   2. Tarayıcının konuşma sentezi (varsa)
 *   3. Hata: kullanıcıya ne olduğu ve ne yapabileceği söylenir
 *
 * Eski cihazlarda speechSynthesis çoğu zaman yoktur; Audio IE9'dan beri
 * vardır. Yeni `fetch`/Promise yoktur; Audio.play() söz döndürürse yakalanır,
 * döndürmezse (eski tarayıcı) oynatma başlatılmış sayılır.
 */
(function (root) {
  'use strict';

  var audioEl = null;
  var gen = 0; // eski çağrıların geç gelen yanıtlarını elemek için
  var canSpeak = !!(root.speechSynthesis && root.SpeechSynthesisUtterance);

  function stop() {
    gen++;
    if (audioEl) {
      try { audioEl.pause(); } catch (e) { /* yok say */ }
      audioEl = null;
    }
    if (canSpeak) {
      try { root.speechSynthesis.cancel(); } catch (e2) { /* yok say */ }
    }
  }

  /** Maddenin ses listesinden en uygun adresi seçer (mp3 önce). */
  function pickAud(list) {
    if (!list || !list.length) return null;
    var fallback = null;
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var u = a && (a.u || a.url);
      if (!u) continue;
      if (/\.mp3(\?|$)/i.test(u)) return u;
      if (!fallback) fallback = u;
    }
    return fallback;
  }

  function speakSynth(word, lang) {
    if (!canSpeak) return false;
    try {
      var u = new root.SpeechSynthesisUtterance(word);
      u.lang = lang === 'tr' ? 'tr-TR' : 'en-US';
      root.speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  }

  /**
   * Kelimeyi seslendirir.
   * cb({ ok: true }) ya da cb({ ok: false, text: '...' })
   */
  function canPlay(aud) {
    return !!pickAud(aud) || canSpeak;
  }

  function say(word, lang, aud, cb) {
    stop();
    var my = gen;
    var url = pickAud(aud);
    var done = false;
    function finish(res) {
      if (done || my !== gen) return;
      done = true;
      cb(res);
    }

    function fallback(why) {
      if (my !== gen) return;
      if (speakSynth(word, lang)) { finish({ ok: true, via: 'synth' }); return; }
      finish({
        ok: false,
        text: why + ' Bu tarayıcıda tarayıcı sesi de yok.'
      });
    }

    if (url) {
      try {
        var a = new root.Audio(url);
        audioEl = a;
        a.onerror = function () { fallback('Ses kaydı çalınamadı.'); };
        var p = a.play();
        if (p && typeof p.then === 'function') {
          p.then(function () { finish({ ok: true, via: 'audio' }); },
                 function () { fallback('Ses kaydı çalınamadı.'); });
        } else {
          finish({ ok: true, via: 'audio' });
        }
        return;
      } catch (e) { /* aşağıdaki yedeğe düş */ }
    }
    fallback('Bu kelime için ses kaydı yok.');
  }

  function externalUrl(word, lang) {
    var base = lang === 'tr' ? 'https://tr.wiktionary.org/wiki/' : 'https://en.wiktionary.org/wiki/';
    return base + encodeURIComponent(String(word == null ? '' : word));
  }

  root.LumenSpeech = {
    canSpeak: canSpeak,
    canPlay: canPlay,
    say: say,
    stop: stop,
    externalUrl: externalUrl
  };
})(typeof window !== 'undefined' ? window : this);

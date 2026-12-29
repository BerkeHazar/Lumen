/**
 * test-fresh.mjs — "cihazda eski veri varken yeni sözlük gelmiyor" regresyonu
 *
 * Retro sürümde sözlük parçaları IndexedDB'de değil, service worker'ın HTTP
 * önbelleğinde (lumen-data-*) tutulur. Eski cihazlar fetch kullanmadığı için
 * (XMLHttpRequest) veri katmanı her zaman AĞ-ÖNCE çalışır: çevrimiçiyken
 * ağdaki kopya kazanır, çevrimdışıyken önbellekteki kopya döner.
 *
 * Bu test o kuralı kilitler:
 *   1. temiz açılış, arama ve madde çalışır, veri önbelleği dolar
 *   2. önbellekteki dizin ve parça ESKİ sahte içerikle bozulur
 *   3. sayfa yenilenir → ağ-öncelikli olduğu için gerçek veri gelir
 *   4. çevrimdışıyken arama ve madde yine çalışır (önbellekten)
 *
 * Playwright projenin bağımlılığı değil:
 *   PLAYWRIGHT_PATH=/yol/node_modules/playwright/index.mjs node tools/test-fresh.mjs
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RAW = process.env.PLAYWRIGHT_PATH || 'playwright';
const PW = path.isAbsolute(RAW) ? pathToFileURL(RAW).href : RAW;
const { chromium } = await import(PW);

const BASE = process.env.LUMEN_URL || 'http://127.0.0.1:8777';
const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(ROOT, '.shots');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`); }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 430, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: 'dark',
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const wait = (ms) => page.waitForTimeout(ms);

/** Arama yapıp ilk sonucu döndürür. */
async function search(q) {
  if (await page.locator('#q').count() === 0) {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await wait(1800);
  }
  await page.fill('#q', '');
  await wait(250);
  await page.fill('#q', q);
  await wait(1100);
  return {
    count: await page.locator('.result').count(),
    first: await page.locator('.result .w').first().textContent().catch(() => null),
  };
}

/** Veri önbelleğine sahte yanıt yazar (eski cihaz kopyası gibi). */
const poisonCache = (urlPath, body) => page.evaluate(async ([p, b]) => {
  const name = (await caches.keys()).find((k) => k.startsWith('lumen-data-'));
  if (!name) return false;
  const c = await caches.open(name);
  await c.put(p, new Response(b, { headers: { 'Content-Type': 'application/json' } }));
  return true;
}, [urlPath, body]);

/* ================================================= 1. temiz açılış ======= */
console.log('\n1. temiz açılış');
await page.goto(BASE, { waitUntil: 'networkidle' });
await wait(2500);
await page.evaluate(() => navigator.serviceWorker.ready);

const first = await search('extravagant');
check('"extravagant" aranınca sonuç var', first.count >= 1, `${first.count} sonuç`);
check('ilk sonuç extravagant', /extravagant/i.test(first.first || ''), first.first || '(yok)');

await page.locator('.result').first().click();
await wait(1500);
check('maddede Türkçe karşılık görünüyor',
  (await page.locator('.wtr-group .trs .tr').count()) >= 1,
  `${await page.locator('.wtr-group .trs .tr').count()} karşılık`);

const cacheStats = await page.evaluate(async () => {
  const names = await caches.keys();
  const name = names.find((k) => k.startsWith('lumen-data-'));
  if (!name) return { name: null, n: 0 };
  const c = await caches.open(name);
  return { name, n: (await c.keys()).length };
});
check('veri önbelleği doldu', cacheStats.n > 0, `${cacheStats.n} kayıt (${cacheStats.name})`);

/* ================================== 2. önbellekte eski kopya ============== */
console.log('\n2. önbellekte eski kopya varken');

/* Eski bir derlemeden kalmış gibi: dizin yalnızca "elephant" biliyor,
   e.json ise sahte tanım taşıyor. */
await poisonCache('data/en-tr/index.json', JSON.stringify([['elephant', 'noun', 'fil']]));
await poisonCache('data/en-tr/e.json', JSON.stringify([
  { w: 'elephant', pos: 'noun', s: [{ pos: 'noun', def: 'Eski kayıttan geliyor.', tr: ['fil'], ex: [] }] },
]));

await page.reload({ waitUntil: 'networkidle' });
await wait(2500);

const afterStale = await search('extravagant');
check('eski önbellek yeni aramayı bozmuyor (ağ öncelikli)', afterStale.count >= 1, `${afterStale.count} sonuç`);
check('sonuç yine extravagant', /extravagant/i.test(afterStale.first || ''), afterStale.first || '(yok)');

await page.goto(`${BASE}/#/w/elephant`, { waitUntil: 'networkidle' });
await wait(2200);
const elephantDef = await page.locator('.row .c-src .def').first().textContent().catch(() => '');
check('"elephant" gerçek veriden geliyor',
  !!elephantDef && !/Eski kayıttan/.test(elephantDef), elephantDef.slice(0, 60) || '(tanım yok)');

const refreshed = await page.evaluate(async () => {
  const name = (await caches.keys()).find((k) => k.startsWith('lumen-data-'));
  const c = await caches.open(name);
  const r = await c.match('data/en-tr/e.json');
  if (!r) return false;
  const txt = await r.text();
  return !/Eski kayıttan/.test(txt);
});
check('önbellek taze kopyayla güncellendi', refreshed);

/* ======================================== 3. çevrimdışı ================== */
console.log('\n3. çevrimdışı');
await ctx.setOffline(true);
await page.reload({ waitUntil: 'domcontentloaded' });
await wait(3500);
const offline = await search('extravagant');
check('çevrimdışı arama çalışıyor', offline.count >= 1, `${offline.count} sonuç`);
await page.goto(`${BASE}/#/w/extravagant`, { waitUntil: 'domcontentloaded' });
await wait(2500);
check('çevrimdışı madde açılıyor',
  /extravagant/i.test(await page.locator('.entry h1').textContent().catch(() => '')),
  await page.locator('.entry h1').textContent().catch(() => '(yok)'));
await page.screenshot({ path: path.join(SHOTS, '95-cevrimdisi.png') });
await ctx.setOffline(false);

/* ======================================== sonuç ========================== */
check('konsol hatası yok', errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED/i.test(e)).length === 0,
  errors.slice(0, 3).join(' | '));

console.log(`\n${pass} geçti${fail ? `, ${fail} başarısız` : ''}`);
await browser.close();
process.exit(fail ? 1 : 0);

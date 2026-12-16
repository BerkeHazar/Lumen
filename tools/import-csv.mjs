#!/usr/bin/env node
/**
 * import-csv.mjs — turkish,english,category biçimindeki CSV sözlük verisini
 * mevcut Lumen verisiyle çakışmadan data/en-tr ve data/tr-en içine işler.
 *
 * Kural: Wiktionary kazanır.
 *   - Mevcut maddede zaten Türkçe/İngilizce karşılık varsa dokunulmaz.
 *   - Karşılığı boş olan mevcut maddeler tamamlanır.
 *   - Sözlükte hiç olmayan kelimeler, phrasal'lar ve deyimler eklenir.
 *
 * Kullanım:
 *   node tools/import-csv.mjs /yol/uniq_tr_en_dict.csv
 */

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA = path.join(ROOT, 'data');

const csvPath = process.argv[2];
if (!csvPath) {
  console.error('Kullanım: node tools/import-csv.mjs <csv-dosyasi>');
  process.exit(1);
}

const CAP = { senses: 10, tr: 8, word: 60 };
const TR_FOLD = { ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', I: 'i', İ: 'i', ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u' };

function chunkOf(word) {
  const first = String(word || '').trim().charAt(0);
  if (!first) return '_';
  const folded = (TR_FOLD[first] || first).toLowerCase();
  return /[a-z]/.test(folded) ? folded : '_';
}

const clean = (s, max = CAP.word) => {
  const v = String(s || '').replace(/\s+/g, ' ').trim();
  return !v || v.length > max ? '' : v;
};

const CAT_POS = {
  phrasals: 'phrase',
  idioms: 'phrase',
  slang: 'argo',
  'british slang': 'argo',
  colloquial: 'günlük',
  technical: 'teknik',
  medical: 'tıp',
  law: 'hukuk',
  computer: 'bilişim',
  'trade/economic': 'ticaret',
  botanic: 'botanik',
  politics: 'siyaset',
  automotive: 'otomotiv',
};

function catToPos(cat) {
  const c = String(cat || '').trim().toLowerCase();
  return CAT_POS[c] || '';
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

async function loadShards(dir) {
  const target = path.join(DATA, dir);
  const files = (await readdir(target)).filter((f) => f.endsWith('.json') && f !== 'index.json');
  const map = new Map();       // exact word -> rec
  const lowerMap = new Map();  // lower word -> rec
  for (const f of files) {
    const rows = JSON.parse(await readFile(path.join(target, f), 'utf8'));
    for (const rec of rows) {
      if (!rec || !rec.w) continue;
      map.set(rec.w, rec);
      const low = rec.w.toLowerCase();
      if (!lowerMap.has(low)) lowerMap.set(low, rec);
    }
  }
  return { map, lowerMap };
}

function firstTr(rec) {
  for (const s of rec.s || []) {
    if (s.tr && s.tr.length) return s.tr[0];
  }
  return '';
}

async function writeDir(dir, map) {
  const target = path.join(DATA, dir);
  await mkdir(target, { recursive: true });

  const buckets = new Map();
  for (const rec of map.values()) {
    const k = chunkOf(rec.w);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(rec);
  }

  const index = [];
  let bytes = 0;

  for (const [letter, list] of [...buckets].sort()) {
    list.sort((a, b) => a.w.localeCompare(b.w, 'tr'));
    const json = JSON.stringify(list);
    await writeFile(path.join(target, `${letter}.json`), json, 'utf8');
    bytes += Buffer.byteLength(json);
    for (const rec of list) index.push([rec.w, rec.pos || '', firstTr(rec)]);
  }

  const indexJson = JSON.stringify(index);
  await writeFile(path.join(target, 'index.json'), indexJson, 'utf8');
  return { count: map.size, letters: [...buckets.keys()].sort(), bytes, indexBytes: Buffer.byteLength(indexJson) };
}

function buildSensesFromGroups(groups) {
  const senses = [];
  for (const [pos, set] of groups) {
    if (senses.length >= CAP.senses) break;
    const tr = [...set].slice(0, CAP.tr);
    if (tr.length) senses.push({ pos, def: '', tr, ex: [] });
  }
  return senses;
}

async function main() {
  console.log('\nLumen — CSV sözlük verisi işleniyor:', csvPath);

  const enGroups = new Map(); // en -> Map(pos -> Set<tr>)
  const trGroups = new Map(); // tr -> Map(pos -> Set<en>)
  let lines = 0;
  let skipped = 0;

  const rl = createInterface({ input: createReadStream(csvPath, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    lines++;
    if (lines === 1 && line.startsWith('turkish,')) continue;
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (cols.length !== 3) { skipped++; continue; }

    const tr = clean(cols[0]);
    const en = clean(cols[1]);
    const pos = catToPos(cols[2]);
    if (!tr || !en) { skipped++; continue; }

    if (!enGroups.has(en)) enGroups.set(en, new Map());
    const eg = enGroups.get(en);
    if (!eg.has(pos)) eg.set(pos, new Set());
    if (eg.get(pos).size < CAP.tr) eg.get(pos).add(tr);

    if (!trGroups.has(tr)) trGroups.set(tr, new Map());
    const tg = trGroups.get(tr);
    if (!tg.has(pos)) tg.set(pos, new Set());
    if (tg.get(pos).size < CAP.tr) tg.get(pos).add(en);
  }

  console.log(`  ${lines.toLocaleString('tr-TR')} satır okundu (${skipped} atlandı)`);
  console.log(`  tekil EN: ${enGroups.size.toLocaleString('tr-TR')}, tekil TR: ${trGroups.size.toLocaleString('tr-TR')}`);

  /* ---- EN -> TR ---- */
  const enStore = await loadShards('en-tr');
  let enAdded = 0, enFilled = 0;
  for (const [w, groups] of enGroups) {
    const existing = enStore.map.get(w) || enStore.lowerMap.get(w.toLowerCase());
    if (existing) {
      const hasTr = (existing.s || []).some((s) => s.tr && s.tr.length);
      if (!hasTr) {
        const extra = buildSensesFromGroups(groups);
        if (extra.length) {
          existing.s = [...extra, ...(existing.s || [])].slice(0, CAP.senses);
          enFilled++;
        }
      }
      continue;
    }
    const senses = buildSensesFromGroups(groups);
    if (!senses.length) continue;
    const rec = { w, pos: senses[0].pos || '', s: senses };
    enStore.map.set(w, rec);
    enStore.lowerMap.set(w.toLowerCase(), rec);
    enAdded++;
  }

  /* ---- TR -> EN ---- */
  const trStore = await loadShards('tr-en');
  let trAdded = 0;
  for (const [w, groups] of trGroups) {
    const existing = trStore.map.get(w) || trStore.lowerMap.get(w.toLocaleLowerCase('tr'));
    if (existing) continue;
    const senses = buildSensesFromGroups(groups);
    if (!senses.length) continue;
    const rec = { w, pos: senses[0].pos || '', s: senses };
    trStore.map.set(w, rec);
    trStore.lowerMap.set(w.toLocaleLowerCase('tr'), rec);
    trAdded++;
  }

  const enMeta = await writeDir('en-tr', enStore.map);
  const trMeta = await writeDir('tr-en', trStore.map);

  const manifestPath = path.join(DATA, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.generated = new Date().toISOString();
  manifest.dirs['en-tr'].count = enMeta.count;
  manifest.dirs['en-tr'].letters = enMeta.letters;
  manifest.dirs['tr-en'].count = trMeta.count;
  manifest.dirs['tr-en'].letters = trMeta.letters;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(`\n  en-tr: +${enAdded.toLocaleString('tr-TR')} yeni, ${enFilled.toLocaleString('tr-TR')} tamamlandı → toplam ${enMeta.count.toLocaleString('tr-TR')} (${(enMeta.bytes / 1048576).toFixed(1)} MB, dizin ${(enMeta.indexBytes / 1048576).toFixed(2)} MB)`);
  console.log(`  tr-en: +${trAdded.toLocaleString('tr-TR')} yeni → toplam ${trMeta.count.toLocaleString('tr-TR')} (${(trMeta.bytes / 1048576).toFixed(1)} MB, dizin ${(trMeta.indexBytes / 1048576).toFixed(2)} MB)`);
  console.log('  manifest.json güncellendi.\n');
}

main().catch((e) => {
  console.error('Hata:', e);
  process.exit(1);
});

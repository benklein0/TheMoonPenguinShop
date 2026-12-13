#!/usr/bin/env node
// scripts/tiktok-shop-import.js
// Saves your TikTok Shop product list so each TikTok post can say which
// product to link (src/tiktokShop.js).
//
// 1. In TikTok Shop Seller Center: Products → Manage products → select all →
//    Export (an .xlsx file). A .csv works too.
// 2. node scripts/tiktok-shop-import.js ~/Downloads/<the export>.xlsx
// 3. Commit and push tiktok-shop/products.json (Railway then uses it).
//
// Re-run whenever you add products to TikTok Shop.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const OUT = path.join(__dirname, '..', 'tiktok-shop', 'products.json');

function decodeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
}

// Minimal .xlsx reader: first worksheet, as rows of strings.
function readXlsx(file) {
  const unzip = p => {
    try { return execFileSync('unzip', ['-p', file, p], { encoding: 'utf8', maxBuffer: 200 * 1024 * 1024 }); } catch { return ''; }
  };
  const shared = [...unzip('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(m => decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const sheet = unzip('xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error('could not read the first sheet of that .xlsx file');
  const colIndex = ref => ref.replace(/\d+/g, '').split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(r => {
    const row = [];
    for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = (c[1].match(/r="([A-Z]+\d+)"/) || [])[1];
      const type = (c[1].match(/t="(\w+)"/) || [])[1];
      const inner = c[2] || '';
      let v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (type === 's') v = shared[+v];
      else if (type === 'inlineStr') v = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('');
      if (ref && v != null) row[colIndex(ref)] = decodeXml(String(v));
    }
    return Array.from(row, x => x ?? '');
  });
}

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/tiktok-shop-import.js <TikTok Shop export .xlsx or .csv>');
    process.exit(1);
  }
  const rows = /\.xlsx$/i.test(file) ? readXlsx(file) : readCsv(file);

  // Exports can have a few header rows; use the first one naming a product name column.
  const isName = h => /^product[ _]?name$|^product[ _]?title$|^title$/i.test(String(h).trim());
  const headerAt = rows.findIndex(r => r.some(isName));
  if (headerAt < 0) {
    console.error('Could not find a "Product name" column. Headers seen:', (rows[0] || []).slice(0, 15).join(' | '));
    process.exit(1);
  }
  const header = rows[headerAt].map(h => String(h).trim());
  const nameCol = header.findIndex(isName);
  const idCol = header.findIndex(h => /^product[ _]?id$/i.test(h));
  const statusCol = header.findIndex(h => /status/i.test(h));
  const skuCol = header.findIndex(h => /seller[ _]?sku/i.test(h));

  // A filled-in bulk-upload template (field keys like product_name in row 1)
  // has 5 rows of instructions and an example before the products.
  const firstData = /_/.test(header[nameCol]) ? headerAt + 6 : headerAt + 1;
  const byKey = new Map();
  for (const r of rows.slice(firstData)) {
    const title = String(r[nameCol] || '').trim();
    const id = idCol >= 0 ? String(r[idCol] || '').trim() : '';
    // Skip filler rows (descriptions of each column) and blank rows.
    if (!title || title.length < 4 || /^(product name|required|optional)/i.test(title)) continue;
    const key = id || title.toLowerCase();
    // Seller SKUs made from Etsy look like ETSY-<listing number> (variations add -1C etc.).
    const sku = skuCol >= 0 ? String(r[skuCol] || '').trim() : '';
    const etsyId = (sku.match(/ETSY-(\d+)/i) || [])[1] || null;
    const prev = byKey.get(key);
    if (!prev) byKey.set(key, { id: id || null, title, etsyListingId: etsyId, status: statusCol >= 0 ? String(r[statusCol] || '').trim() : null });
    else if (!prev.etsyListingId && etsyId) prev.etsyListingId = etsyId;
  }
  const products = [...byKey.values()];
  if (!products.length) {
    console.error('No products found in that file.');
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ importedAt: new Date().toISOString(), source: path.basename(file), products }, null, 2) + '\n');
  console.log(`✅ Saved ${products.length} TikTok Shop products to tiktok-shop/products.json`);
  console.log('   Commit and push that file so the poster on Railway uses it.');
}

main();

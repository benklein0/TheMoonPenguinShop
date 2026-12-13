#!/usr/bin/env node
// scripts/tiktok-shop-sheet.js
// Lists the Etsy products that aren't in TikTok Shop yet, in TikTok's
// bulk-upload format, so you can add them all at once.
//
//   node scripts/tiktok-shop-sheet.js
//
// Reads the shop catalog (docs/products.json, kept current from Etsy every
// hour) and your TikTok Shop list (tiktok-shop/products.json, from
// scripts/tiktok-shop-import.js; without it every product is listed).
// Writes tmp/tiktok-shop-to-add.csv.
//
// TikTok's bulk template is different for each category, so in Seller
// Center download the template for each category in the "category" column
// (Products → Add products → Bulk upload), then copy these columns in: the
// column names match the template's field keys (row 1). Still yours to fill:
// package weight and size, and any category-specific questions.

const fs = require('fs');
const path = require('path');
const { missingFromTikTok, loadTikTokProducts, features } = require('../src/tiktokShop');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'tiktok-shop-to-add.csv');

// Suggested TikTok category per item type (check against Seller Center's list).
const CATEGORY = {
  pill: 'Medical Supplies/Pill Dispensers',
  mirror: 'Beauty & Personal Care/Makeup Tools/Compact Mirrors',
  keychain: 'Fashion Accessories/Keychains',
  hook: 'Luggage & Bags/Bag Accessories',
  charm: 'Luggage & Bags/Bag Accessories',
  wallet: 'Luggage & Bags/Wallets & Card Holders',
};

const csvCell = v => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function main() {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'products.json'), 'utf8'))
    .filter(p => p.inStock !== false && (p.quantity ?? 1) > 0);
  const onTikTok = loadTikTokProducts();
  const missing = missingFromTikTok(catalog, onTikTok);

  const imageCols = ['main_image', ...Array.from({ length: 8 }, (_, i) => `image_${i + 2}`)];
  const cols = ['category', 'product_name', 'product_description', 'price', 'quantity', 'seller_sku',
    ...imageCols, 'parcel_weight', 'parcel_length', 'parcel_width', 'parcel_height', 'etsy_url', 'needs_you'];

  const rows = missing.map(p => {
    const { type } = features(p.title);
    const category = CATEGORY[type] || '';
    const imgs = (p.images || []).slice(0, 9);
    const needs = ['package weight + size'];
    if (!category) needs.push('pick a category');
    return {
      category,
      product_name: p.title.slice(0, 255),
      product_description: (p.description || '').trim(),
      price: p.price,
      quantity: p.quantity ?? 1,
      seller_sku: `ETSY-${p.listingId || p.id}`,
      ...Object.fromEntries(imageCols.map((c, i) => [c, imgs[i] || ''])),
      etsy_url: p.etsyUrl || '',
      needs_you: needs.join('; '),
    };
  }).sort((a, b) => (a.category || 'zzz').localeCompare(b.category || 'zzz') || a.product_name.localeCompare(b.product_name));

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\n') + '\n');

  const byCat = {};
  for (const r of rows) byCat[r.category || '(pick a category)'] = (byCat[r.category || '(pick a category)'] || 0) + 1;
  console.log(`${catalog.length} Etsy products in stock, ${onTikTok.length} TikTok Shop products on file.`);
  console.log(`${rows.length} to add, written to tmp/tiktok-shop-to-add.csv:`);
  for (const [c, n] of Object.entries(byCat)) console.log(`   ${String(n).padStart(3)}  ${c}`);
}

main();

#!/usr/bin/env node
// scripts/tiktok-shop-sync.js
// Makes TikTok Shop match Etsy: anything sold or gone on Etsy is set to
// Deactivated on TikTok, anything back in stock is set Live again. The pieces
// are one of a kind, so this keeps one from selling twice.
// No TikTok Shop API needed: it fills in Seller Center's batch-edit file.
//
// 1. Seller Center: Products → Manage products → select all → Batch edit →
//    "All information" → download the template (one file per 100 products).
//    Download a fresh one each time: uploading it sets every field back to
//    what the file says, so an old file would undo edits made since.
// 2. node scripts/tiktok-shop-sync.js ~/Downloads/Tiktoksellercenter_batchedit_*.xlsx
//    (add --prices to also copy Etsy prices over)
// 3. Upload the -synced.xlsx files from tmp/tiktok-shop-sync/ back in
//    Seller Center (Batch edit → Upload).
//
// Reads the Etsy catalog the website uses (rebuilt from Etsy every hour;
// docs/products.json here if the site can't be reached). Sold listings
// stay in it, marked sold out, for 14 days, then drop out.
//
// Only products it can match to one Etsy listing are changed: status (and
// with --prices, price). A product matched by title also gets the Seller
// SKU ETSY-<listing>, so from then on it's linked for good and is switched
// off once its listing is gone, even after it drops out of the catalog.
// Anything it can't match is left alone and listed in the report.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { matchEtsyListing, loadTikTokProducts } = require('../src/tiktokShop');

const ROOT = path.join(__dirname, '..');
const CATALOG_URL = 'https://themoonpenguinshop.com/products.json';
const OUT_DIR = path.join(ROOT, 'tmp', 'tiktok-shop-sync');
const LIVE = 'Live(1)';
const OFF = 'Deactivated(2)';

const decodeXml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');
const encodeXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The template's first sheet as { rowNumber: { colLetters: value } }.
function readCells(dir) {
  const read = p => (fs.existsSync(path.join(dir, p)) ? fs.readFileSync(path.join(dir, p), 'utf8') : '');
  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(m => decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const rows = {};
  for (const c of read('xl/worksheets/sheet1.xml').matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, col, row] = (c[1].match(/r="([A-Z]+)(\d+)"/) || []);
    if (!col) continue;
    const type = (c[1].match(/t="(\w+)"/) || [])[1];
    const inner = c[2] || '';
    let v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
    if (type === 's') v = shared[+v];
    else if (type === 'inlineStr') v = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('');
    if (v != null) (rows[row] = rows[row] || {})[col] = type === 's' ? v : decodeXml(String(v));
  }
  return rows;
}

// Rewrites single cells in sheet1, keeping each cell's style.
function setCells(dir, edits) {
  const file = path.join(dir, 'xl/worksheets/sheet1.xml');
  let xml = fs.readFileSync(file, 'utf8');
  for (const [ref, value] of edits) {
    const re = new RegExp(`<c ([^>]*?)r="${ref}"([^>]*?)(?:\\/>|>[\\s\\S]*?<\\/c>)`);
    const m = xml.match(re);
    if (!m) throw new Error(`cell ${ref} not found in the template`);
    const style = ((m[1] + m[2]).match(/\ss="\d+"/) || [''])[0];
    const cell = typeof value === 'number'
      ? `<c r="${ref}"${style}><v>${value}</v></c>`
      : `<c r="${ref}"${style} t="inlineStr"><is><t>${encodeXml(value)}</t></is></c>`;
    xml = xml.replace(re, cell);
  }
  fs.writeFileSync(file, xml);
}

const csvCell = v => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function loadCatalog() {
  try {
    const res = await fetch(CATALOG_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data) || !data.length) throw new Error('empty');
    return data;
  } catch (e) {
    console.warn(`⚠️  Couldn't load ${CATALOG_URL} (${e.message}); using docs/products.json here, which may be behind. git pull first.`);
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'products.json'), 'utf8'));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const syncPrices = args.includes('--prices');
  const files = args.filter(a => !a.startsWith('--'));
  if (!files.length) {
    console.error('Usage: node scripts/tiktok-shop-sync.js [--prices] <Seller Center batch-edit .xlsx>...');
    process.exit(1);
  }

  const catalog = await loadCatalog();
  const byListing = new Map(catalog.map(c => [String(c.listingId || c.id), c]));
  // Product ids already linked to a listing by an earlier import.
  const known = new Map(loadTikTokProducts().filter(p => p.id && p.etsyListingId).map(p => [p.id, String(p.etsyListingId)]));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const report = [['file', 'product_id', 'tiktok_title', 'matched_by', 'etsy_listing', 'etsy_title', 'etsy_in_stock', 'status_before', 'status_after', 'price_before', 'etsy_price', 'price_after', 'sku_before', 'sku_after', 'note']];
  const totals = { off: 0, on: 0, price: 0, sku: 0, unmatched: 0, rows: 0 };

  for (const file of files) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-sync-'));
    execFileSync('unzip', ['-q', '-o', file, '-d', work]);
    const rows = readCells(work);
    const keys = rows['1'] || {};
    const col = name => Object.keys(keys).find(k => keys[k] === name);
    const C = { id: col('product_id'), title: col('product_name'), status: col('product_status'), price: col('price'), sku: col('seller_sku') };
    if (!C.id || !C.status || !C.title) {
      console.error(`⚠️  ${path.basename(file)}: not a batch-edit template (no product_id / product_status columns). Skipped.`);
      continue;
    }

    const edits = new Map();
    let changed = 0;
    for (const [rowNum, r] of Object.entries(rows)) {
      const id = String(r[C.id] || '').trim();
      if (!/^\d{6,}$/.test(id)) continue; // header and help rows
      totals.rows++;
      const title = String(r[C.title] || '').trim();
      const sku = String(r[C.sku] || '');
      const status = String(r[C.status] || '').trim();
      const price = r[C.price] != null && r[C.price] !== '' ? +r[C.price] : null;

      // Which Etsy listing: the ETSY- SKU, an earlier import's link, or the title.
      let listing = (sku.match(/ETSY-(\d+)/i) || [])[1] || known.get(id) || null;
      let by = listing ? (/ETSY-/i.test(sku) ? 'sku' : 'earlier import') : null;
      let item = listing ? byListing.get(listing) : null;
      let note = '';
      if (!listing) {
        const m = matchEtsyListing(title, catalog);
        if (m && m.exact) { item = m.item; listing = String(item.listingId || item.id); by = `title (${m.score.toFixed(2)})`; }
        else note = m ? `closest Etsy title isn't certain (${m.score.toFixed(2)}): ${m.item.title}` : 'no Etsy listing with a similar title';
      }

      let statusAfter = status;
      let priceAfter = price;
      if (listing && !item) {
        // Linked by SKU to a listing that's no longer in the shop at all.
        statusAfter = OFF;
        note = 'Etsy listing is gone from the shop';
      } else if (item) {
        statusAfter = item.inStock ? LIVE : OFF;
        if (syncPrices && item.price != null && price !== +item.price) priceAfter = +item.price;
      } else {
        totals.unmatched++;
      }

      if (statusAfter !== status && C.status) { edits.set(`${C.status}${rowNum}`, statusAfter); statusAfter === OFF ? totals.off++ : totals.on++; }
      if (priceAfter !== price && C.price) { edits.set(`${C.price}${rowNum}`, priceAfter); totals.price++; }
      // Title matches get an ETSY- Seller SKU (keeping a variant suffix like -1C).
      let skuAfter = sku;
      if (item && by && by.startsWith('title') && C.sku && !/ETSY-\d+/i.test(sku)) {
        const suffix = (sku.match(/^MPS-\d+(-.+)$/i) || [])[1] || '';
        skuAfter = `ETSY-${listing}${suffix}`;
        edits.set(`${C.sku}${rowNum}`, skuAfter);
        totals.sku++;
      }
      if (statusAfter !== status || priceAfter !== price || skuAfter !== sku) changed++;

      report.push([path.basename(file), id, title, by || '', listing || '', item ? item.title : '', item ? (item.inStock ? 'yes' : 'no') : '',
        status, statusAfter, price ?? '', item ? item.price : '', priceAfter ?? '', sku, skuAfter, note]);
    }

    if (edits.size) {
      setCells(work, edits);
      const out = path.join(OUT_DIR, path.basename(file).replace(/\.xlsx$/i, '') + '-synced.xlsx');
      fs.rmSync(out, { force: true });
      execFileSync('zip', ['-q', '-X', '-r', out, '.'], { cwd: work });
      console.log(`📝 ${path.basename(file)}: ${changed} products changed → ${path.relative(ROOT, out)}`);
    } else {
      console.log(`✅ ${path.basename(file)}: already matches Etsy, nothing to upload`);
    }
    fs.rmSync(work, { recursive: true, force: true });
  }

  const reportFile = path.join(OUT_DIR, 'report.csv');
  fs.writeFileSync(reportFile, report.map(r => r.map(csvCell).join(',')).join('\n') + '\n');
  console.log(`\n${totals.rows} TikTok products checked: ${totals.off} to deactivate, ${totals.on} to set live` +
    (syncPrices ? `, ${totals.price} price changes` : '') + `, ${totals.sku} Seller SKUs linked to Etsy, ` +
    `${totals.unmatched} not matched to Etsy (left as they are; see the note column).`);
  console.log(`Details: ${path.relative(ROOT, reportFile)}`);
  if (totals.off + totals.on + totals.price + totals.sku) console.log('Upload the -synced.xlsx files in Seller Center: Products → Batch edit → Upload.');
}

main().catch(e => { console.error(e.message); process.exit(1); });

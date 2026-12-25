#!/usr/bin/env node
// scripts/tiktok-shop-sync.js
// Makes TikTok Shop match Etsy: anything sold or gone on Etsy is set to
// Deactivated on TikTok, anything back in stock is set Live again. The pieces
// are one of a kind, so this keeps one from selling twice.
// No TikTok Shop API needed: it fills in Seller Center's batch-edit file.
//
// 1. Seller Center: Products → Manage products → select products → Batch
//    edit → "All information" → download. Repeat until every product is in
//    a download (one export only takes so many, so it's 1–3 zips).
//    Download fresh ones each time: uploading sets every field back to what
//    the file says, so an old file would undo edits made since.
// 2. node scripts/tiktok-shop-sync.js
//    With no file names it uses all of the newest batch-edit downloads in
//    ~/Downloads (the ones with the latest date in their name). Or name the
//    .zip / .xlsx files. Each zip holds one .xlsx per category; products that
//    appear in more than one download are only handled once.
//    (add --prices to also copy Etsy prices over)
// 3. Upload every file in tmp/tiktok-shop-sync/ that starts with "upload-"
//    in Seller Center (Batch edit → Upload). The folder is emptied at the
//    start of each run, so only this run's files are there.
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

// The newest batch-edit downloads in ~/Downloads: every .zip/.xlsx whose
// name carries the latest date (Seller Center names them
// Tiktoksellercenter_batchedit_<yyyymmdd>_..., " (1)", " (2)" for repeats).
function newestDownloads() {
  const dir = path.join(os.homedir(), 'Downloads');
  const found = fs.readdirSync(dir)
    .map(f => ({ f, date: (f.match(/^Tiktoksellercenter_batchedit_(\d{8})_.*\.(zip|xlsx)$/i) || [])[1] }))
    .filter(x => x.date && fs.statSync(path.join(dir, x.f)).isFile());
  if (!found.length) return [];
  const latest = found.map(x => x.date).sort().pop();
  return found.filter(x => x.date === latest).map(x => path.join(dir, x.f)).sort();
}

// Every spreadsheet in the inputs: a .zip is unpacked, an .xlsx used as is.
function spreadsheets(inputs) {
  const out = [];
  for (const a of inputs) {
    if (!fs.existsSync(a)) {
      console.error(`⚠️  ${a}: no such file. (Seller Center downloads are usually .zip files.)`);
      process.exit(1);
    }
    if (/\.zip$/i.test(a)) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-zip-'));
      execFileSync('unzip', ['-q', '-o', a, '-d', dir]);
      const inside = fs.readdirSync(dir).filter(f => /\.xlsx$/i.test(f) && !f.startsWith('~$')).sort();
      if (!inside.length) console.warn(`⚠️  ${path.basename(a)}: no .xlsx files inside, skipped.`);
      out.push(...inside.map(f => ({ file: path.join(dir, f), from: `${path.basename(a)} → ${f}` })));
    } else out.push({ file: a, from: path.basename(a) });
  }
  return out;
}

// Unpacks one spreadsheet and finds its columns and products.
function openSheet(sheet) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-sync-'));
  execFileSync('unzip', ['-q', '-o', sheet.file, '-d', work]);
  const rows = readCells(work);
  const keys = rows['1'] || {};
  const col = name => Object.keys(keys).find(k => keys[k] === name);
  const C = { id: col('product_id'), title: col('product_name'), status: col('product_status'), price: col('price'), sku: col('seller_sku'), skuId: col('sku_id'), cat: col('category') };
  const productRows = Object.entries(rows).filter(([, r]) => C.id && /^\d{6,}$/.test(String(r[C.id] || '').trim()));
  const ids = new Set(productRows.map(([, r]) => String(r[C.id]).trim()));
  const category = productRows.length && C.cat ? String(productRows[0][1][C.cat] || '').replace(/\s*\(\d+\)\s*$/, '') : '';
  return { ...sheet, work, rows, C, productRows, ids, category };
}

const slug = s => String(s || 'products').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'products';

async function main() {
  const args = process.argv.slice(2);
  const syncPrices = args.includes('--prices');
  let inputs = args.filter(x => !x.startsWith('--'));
  if (!inputs.length) {
    inputs = newestDownloads();
    if (!inputs.length) {
      console.error('No Seller Center batch-edit downloads (Tiktoksellercenter_batchedit_...) in ~/Downloads.\n' +
        'Usage: node scripts/tiktok-shop-sync.js [--prices] [<download .zip / .xlsx>...]');
      process.exit(1);
    }
    console.log(`Using the newest downloads in ~/Downloads:\n${inputs.map(f => `   ${path.basename(f)}`).join('\n')}\n`);
  }

  // Open every spreadsheet; biggest first, so a smaller download that's
  // all repeats of products already covered is dropped as a duplicate.
  const sheets = [];
  for (const s of spreadsheets(inputs)) {
    const o = openSheet(s);
    if (!o.C.id || !o.C.status || !o.C.title) {
      console.warn(`⚠️  ${o.from}: not a batch-edit template (no product_id / product_status columns), skipped.`);
      fs.rmSync(o.work, { recursive: true, force: true });
    } else if (!o.ids.size) {
      fs.rmSync(o.work, { recursive: true, force: true });
    } else sheets.push(o);
  }
  sheets.sort((a, b) => b.ids.size - a.ids.size);
  const covered = new Set();
  const toDo = [];
  let repeats = 0;
  for (const sh of sheets) {
    if ([...sh.ids].every(id => covered.has(id))) {
      repeats++;
      fs.rmSync(sh.work, { recursive: true, force: true });
      continue;
    }
    sh.ids.forEach(id => covered.add(id));
    toDo.push(sh);
  }
  console.log(`${sheets.length} spreadsheets, ${covered.size} different products` +
    (repeats ? ` (${repeats} spreadsheet${repeats === 1 ? '' : 's'} only repeated products from another download, skipped)` : '') + '\n');
  if (!toDo.length) {
    console.error('No products found in those files.');
    process.exit(1);
  }

  const catalog = await loadCatalog();
  // A listing can be in the catalog twice (an old sold copy): in stock wins.
  const byListing = new Map();
  for (const c of catalog) {
    const k = String(c.listingId || c.id);
    if (!byListing.has(k) || (c.inStock && !byListing.get(k).inStock)) byListing.set(k, c);
  }
  // Product ids already linked to a listing by an earlier import.
  const known = new Map(loadTikTokProducts().filter(p => p.id && p.etsyListingId).map(p => [p.id, String(p.etsyListingId)]));

  // Start from an empty folder so only this run's files are there to upload.
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of fs.readdirSync(OUT_DIR)) if (/\.(xlsx|csv)$/i.test(f)) fs.rmSync(path.join(OUT_DIR, f), { force: true });
  const done = new Set(); // product rows already counted (a product in two downloads)
  const seen = new Map(); // product id -> { id, title, etsyListingId, status, prices }
  let uploadN = 0;
  const report = [['file', 'product_id', 'tiktok_title', 'matched_by', 'etsy_listing', 'etsy_title', 'etsy_in_stock', 'status_before', 'status_after', 'price_before', 'etsy_price', 'price_after', 'sku_before', 'sku_after', 'note']];
  const totals = { off: 0, on: 0, price: 0, sku: 0, unmatched: 0, rows: 0 };

  for (const sh of toDo) {
    const { work, C, productRows } = sh;
    const edits = new Map();
    let changed = 0;
    for (const [rowNum, r] of productRows) {
      const id = String(r[C.id] || '').trim();
      // A product in two downloads gets the same edits in both, counted once.
      const rowKey = `${id}|${(C.skuId && r[C.skuId]) || r[C.sku] || rowNum}`;
      const repeat = done.has(rowKey);
      done.add(rowKey);
      if (!repeat) totals.rows++;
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
      } else if (!repeat) {
        totals.unmatched++;
      }

      const count = k => { if (!repeat) totals[k]++; };
      if (statusAfter !== status && C.status) { edits.set(`${C.status}${rowNum}`, statusAfter); count(statusAfter === OFF ? 'off' : 'on'); }
      if (priceAfter !== price && C.price) { edits.set(`${C.price}${rowNum}`, priceAfter); count('price'); }
      // Title matches get an ETSY- Seller SKU (keeping a variant suffix like -1C).
      let skuAfter = sku;
      if (item && by && by.startsWith('title') && C.sku && !/ETSY-\d+/i.test(sku)) {
        const suffix = (sku.match(/^MPS-\d+(-.+)$/i) || [])[1] || '';
        skuAfter = `ETSY-${listing}${suffix}`;
        edits.set(`${C.sku}${rowNum}`, skuAfter);
        count('sku');
      }
      if (statusAfter !== status || priceAfter !== price || skuAfter !== sku) changed++;
      // What TikTok Shop will say once the files are uploaded (all variants' prices).
      const rec = seen.get(id) || { id, title, etsyListingId: listing || null, status: statusAfter, prices: new Set() };
      if (priceAfter != null) rec.prices.add(+priceAfter);
      if (statusAfter === LIVE) rec.status = LIVE;
      seen.set(id, rec);
      if (repeat) continue;

      report.push([sh.from, id, title, by || '', listing || '', item ? item.title : '', item ? (item.inStock ? 'yes' : 'no') : '',
        status, statusAfter, price ?? '', item ? item.price : '', priceAfter ?? '', sku, skuAfter, note]);
    }

    if (edits.size) {
      setCells(work, edits);
      const out = path.join(OUT_DIR, `upload-${++uploadN}-${slug(sh.category)}.xlsx`);
      execFileSync('zip', ['-q', '-X', '-r', out, '.'], { cwd: work });
      console.log(`📝 ${sh.from} (${sh.category || 'products'}, ${sh.ids.size}): ${changed} rows changed → ${path.relative(ROOT, out)}`);
    } else {
      console.log(`✅ ${sh.from} (${sh.category || 'products'}, ${sh.ids.size}): already matches Etsy, nothing to upload`);
    }
    fs.rmSync(work, { recursive: true, force: true });
  }

  const reportFile = path.join(OUT_DIR, 'report.csv');
  fs.writeFileSync(reportFile, report.map(r => r.map(csvCell).join(',')).join('\n') + '\n');
  console.log(`\n${totals.rows} TikTok products checked: ${totals.off} to deactivate, ${totals.on} to set live` +
    (syncPrices ? `, ${totals.price} price changes` : '') + `, ${totals.sku} Seller SKUs linked to Etsy, ` +
    `${totals.unmatched} not matched to Etsy (left as they are; see the note column).`);
  console.log(`Details: ${path.relative(ROOT, reportFile)}`);

  // Record each product's TikTok Shop price and status (as they'll be after
  // the upload) so the poster only sends a reel to TikTok when the price it
  // shows is the TikTok Shop price (src/tiktokShop.js tiktokPriceCheck).
  // Products not in these downloads keep what was recorded before.
  if (syncPrices) {
    const file = path.join(ROOT, 'tiktok-shop', 'products.json');
    let old = { products: [] };
    try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const merged = new Map((old.products || []).map(p => [p.id, p]));
    for (const r of seen.values()) {
      const prev = merged.get(r.id) || {};
      merged.set(r.id, { ...prev, id: r.id, title: r.title, etsyListingId: r.etsyListingId || prev.etsyListingId || null,
        status: r.status, prices: [...r.prices].sort((a, b) => a - b) });
    }
    fs.writeFileSync(file, JSON.stringify({ ...old, pricesSyncedAt: new Date().toISOString(), products: [...merged.values()] }, null, 2) + '\n');
    console.log(`Recorded ${seen.size} TikTok Shop prices in tiktok-shop/products.json. After uploading, commit and push it so TikTok posts are checked against those prices.`);
  }
  if (uploadN) console.log(`Upload ${uploadN === 1 ? 'the upload-1 file' : `all ${uploadN} upload-… files`} in tmp/tiktok-shop-sync/: Seller Center → Products → Batch edit → Upload.`);
}

main().catch(e => { console.error(e.message); process.exit(1); });

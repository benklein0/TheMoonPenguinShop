// src/stockSync.js
// Keeps the storefront's "in stock" status honest.
//
// docs/products.json is a one-time snapshot from when the shop page was
// built (April) -- nothing has ever updated it since, so a listing that
// sells out on Etsy and isn't auto-renewed just silently stays "in stock"
// and buyable on the site forever. (This is exactly how an order came in
// for "Red Resin Fox Pill Box: Stainless Steel Travel Medicine Organizer"
// on 2026-10-22 weeks after it was actually gone from Etsy.)
//
// Live listings come from the Etsy Open API (getListingsByShop with
// state=active, signed in as the shop owner -- see src/etsyAuth.js and
// scripts/etsy-auth.js). Needs ETSY_API_KEY (keystring), ETSY_SHARED_SECRET
// and ETSY_REFRESH_TOKEN in Railway. Signing in matters: key-only requests
// can't page past the first 100 listings, and the shop has more than that.
// A listing that's sold out or deactivated isn't "active", so "this product
// isn't among the active listings" means it's no longer purchasable.
//
// The feed is only pushed when the sold-out list changes (or once a day, so
// shop.html never sees it as stale), so running this hourly doesn't flood
// the stock branch with identical commits.
//
// Prices come from the same listings: a product's price on the site is
// whatever Etsy has for its live listing (USD only; anything else keeps the
// products.json price). Each live product's price goes in the feed's
// `prices` map, and shop.html overlays it the same way as sold-out status.
//
// The feed is a small {updated, outOfStock: [slug, ...], soldOutIds, prices}
// file on a dedicated `stock` branch (GitHub Contents API; needs a
// GITHUB_TOKEN with Contents read/write on this repo), which docs/shop.html
// fetches client-side and overlays onto inStock.
//
// When the listings come from the API, docs/products.json itself is also
// rebuilt from them (src/catalog.js) and committed to main when it changed,
// so new listings show up on the site and long-gone ones leave it. Commits
// under docs/ don't redeploy the poster (watchPatterns in railway.toml).
//
// If the API is unavailable (not signed in, Etsy down), we fall back to
// EtsyListingsDownload.csv at the repo root: Etsy's own "Download data"
// export of active listings (Shop Manager > Settings > Options > Download
// Data). Scraping the shop page is not an option -- Etsy's bot protection
// 403s it.
//
// Matching: a product counts as live if its title matches a live listing,
// or its main photo is that listing's main photo. Many listings
// have been retitled since products.json was built, and Etsy keeps the
// photo IDs across a retitle. Only the MAIN photo is used -- secondary
// photos are shared between color variants of the same design, so matching
// on them would keep sold-out variants "in stock".
const axios = require('axios');
const { getEtsyAccessToken, hasEtsySignIn } = require('./etsyAuth');
const { buildCatalog } = require('./catalog');
const fs = require('fs');
const path = require('path');

const ETSY_API = 'https://openapi.etsy.com/v3/application';
const SHOP_NAME = 'TheMoonPenguinShop';
const PRODUCTS_PATH = path.join(process.cwd(), 'docs', 'products.json');
const LISTINGS_CSV_PATH = path.join(process.cwd(), 'EtsyListingsDownload.csv');

const GITHUB_REPO = 'benklein0/TheMoonPenguinShop';
const STOCK_BRANCH = 'stock';
const STOCK_FILE_PATH = 'stock.json';
const CATALOG_PATH = 'docs/products.json'; // on main, served by GitHub Pages
const FEED_REFRESH_MS = 1000 * 60 * 60 * 24; // re-push unchanged feed daily (shop.html rejects >4 days)

function normalizeTitle(t) {
  return (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Etsy image URLs look like .../r/il/9e7caf/8040890546/il_fullxfull...;
// the numeric part is the photo's ID and survives a listing retitle.
function mainImageId(images) {
  const m = /\/il\/\w+\/(\d+)\//.exec(String(images || ''));
  return m ? m[1] : null;
}

async function etsyGet(pathname, params) {
  return axios.get(`${ETSY_API}${pathname}`, {
    params,
    headers: {
      'x-api-key': `${process.env.ETSY_API_KEY}:${process.env.ETSY_SHARED_SECRET}`,
      Authorization: `Bearer ${await getEtsyAccessToken()}`,
    },
    // Etsy wants array params as a comma list (includes=Images,Shop).
    paramsSerializer: p => new URLSearchParams(
      Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)])
    ).toString(),
    timeout: 20000,
  });
}

let cachedShopId = process.env.ETSY_SHOP_ID || null;
async function getShopId() {
  if (cachedShopId) return cachedShopId;
  const res = await etsyGet('/shops', { shop_name: SHOP_NAME });
  const shop = (res.data.results || []).find(s => s.shop_name.toLowerCase() === SHOP_NAME.toLowerCase());
  if (!shop) throw new Error(`shop "${SHOP_NAME}" not found`);
  cachedShopId = shop.shop_id;
  return cachedShopId;
}

// The API hands back titles HTML-escaped ("Resin &amp; Brass"), the CSV
// export and products.json don't.
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// Paging is by offset, and many listings share a timestamp (colour variants
// are copies), so pages could in principle overlap or skip ties. Collect by
// listing_id and, if a pass comes up short of Etsy's count, page again in
// other orders and merge. (In practice one pass has always been complete;
// what moves hour to hour is Etsy's own count of active listings.)
const LISTING_PASSES = [
  { sort_on: 'created', sort_order: 'asc' },
  { sort_on: 'created', sort_order: 'desc' },
  { sort_on: 'updated', sort_order: 'asc' },
  { sort_on: 'price', sort_order: 'asc' },
  { sort_on: 'updated', sort_order: 'desc' },
];

// Every active listing, as Etsy returns it (deduped by listing_id).
// `includes` defaults to Images; the poster also asks for Videos.
async function fetchActiveListingsRaw({ includes = ['Images'] } = {}) {
  const shopId = await getShopId();
  const byId = new Map();
  let total = null;
  let duplicates = 0;
  let passes = 0;
  for (const order of LISTING_PASSES) {
    passes++;
    for (let offset = 0; ; offset += 100) {
      const res = await etsyGet(`/shops/${shopId}/listings`, {
        state: 'active', limit: 100, offset, ...order, includes,
      });
      total = res.data.count;
      const page = res.data.results || [];
      for (const l of page) {
        if (byId.has(l.listing_id)) { duplicates++; continue; }
        byId.set(l.listing_id, l);
      }
      if (page.length < 100 || offset + 100 >= total) break;
    }
    if (byId.size >= total) break;
  }
  console.log(`📦 Etsy API: ${byId.size} of ${total} active listings in ${passes} pass(es), ${duplicates} repeated across pages`);
  if (byId.size < total) throw new Error(`only received ${byId.size} of ${total} active listings`);
  return [...byId.values()];
}

// The Etsy API can be used when the keys and the shop sign-in are set up.
function canUseEtsyApi() {
  return Boolean(process.env.ETSY_API_KEY && process.env.ETSY_SHARED_SECRET && hasEtsySignIn());
}

// Every active listing's title, main photo ID and price, straight from Etsy.
async function fetchActiveListings() {
  const listings = [];
  for (const l of await fetchActiveListingsRaw()) {
    if (l.state !== 'active' || l.quantity <= 0) continue;
    const main = (l.images || []).slice().sort((a, b) => a.rank - b.rank)[0];
    listings.push({
      title: decodeEntities(l.title),
      mainImage: main ? String(main.listing_image_id) : null,
      price: l.price ? l.price.amount / l.price.divisor : null,
      currency: l.price ? l.price.currency_code : null,
      raw: l, // the full API listing, for rebuilding products.json (catalog.js)
    });
  }
  return listings;
}

// Minimal RFC 4180 parser: quoted fields may contain commas, newlines and
// doubled quotes (Etsy's DESCRIPTION column has all three).
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v !== ''));
}

// Reads Etsy's listings export and returns the live listings (same shape as
// fetchActiveListings).
function readListingsCsv() {
  const [header, ...rows] = parseCsv(fs.readFileSync(LISTINGS_CSV_PATH, 'utf8').replace(/^\uFEFF/, ''));
  const col = name => header.indexOf(name);
  const [iTitle, iQty, iImage, iPrice, iCurrency] = [col('TITLE'), col('QUANTITY'), col('IMAGE1'), col('PRICE'), col('CURRENCY_CODE')];
  if (iTitle < 0 || iImage < 0) throw new Error('missing TITLE/IMAGE1 columns');
  const listings = [];
  for (const r of rows) {
    if (iQty >= 0 && Number(r[iQty]) <= 0) continue; // exported but none left
    const price = iPrice >= 0 ? Number(r[iPrice]) : NaN;
    listings.push({
      title: r[iTitle],
      mainImage: mainImageId(r[iImage]),
      price: Number.isFinite(price) ? price : null,
      currency: iCurrency >= 0 ? r[iCurrency] : null,
    });
  }
  return listings;
}

// Turns live listings into the feed: which products are sold out, and the
// current price of each product that is still live. A product matches a
// listing by title first, then by main photo.
//
// Keys: outOfStock lists slugs (what shop.html has always read), but slugs
// aren't unique -- six colour variants have slugs cut to the same 60
// characters -- so soldOutIds and prices are keyed by product id, which is.
function buildFeed(products, listings) {
  const byTitle = new Map();
  const byImage = new Map();
  for (const l of listings) {
    const t = normalizeTitle(l.title);
    if (!byTitle.has(t)) byTitle.set(t, l);
    if (l.mainImage && !byImage.has(l.mainImage)) byImage.set(l.mainImage, l);
  }

  const outOfStock = [];
  const soldOutIds = [];
  const prices = {};
  for (const p of products) {
    const listing = byTitle.get(normalizeTitle(p.title)) || byImage.get(mainImageId(p.images));
    if (!listing) { outOfStock.push(p.slug); soldOutIds.push(p.id); continue; }
    if (listing.currency === 'USD' && Number.isFinite(listing.price) && listing.price > 0) {
      prices[p.id] = Math.round(listing.price * 100) / 100;
    }
  }
  return { outOfStock, soldOutIds, prices };
}

async function githubRequest(method, url, token, data, params) {
  return axios({
    method,
    url,
    data,
    params,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
}

async function getStockFile(token) {
  try {
    const res = await githubRequest(
      'get',
      `https://api.github.com/repos/${GITHUB_REPO}/contents/${STOCK_FILE_PATH}`,
      token,
      undefined,
      { ref: STOCK_BRANCH }
    );
    const content = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
    return { sha: res.data.sha, content };
  } catch (e) {
    if (e.response && e.response.status === 404) return { sha: null, content: null }; // file or branch doesn't exist yet
    throw e;
  }
}

async function ensureStockBranch(token) {
  try {
    await githubRequest('get', `https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/${STOCK_BRANCH}`, token);
    return; // already exists
  } catch (e) {
    if (!e.response || e.response.status !== 404) throw e;
  }
  const mainRef = await githubRequest('get', `https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/main`, token);
  await githubRequest('post', `https://api.github.com/repos/${GITHUB_REPO}/git/refs`, token, {
    ref: `refs/heads/${STOCK_BRANCH}`,
    sha: mainRef.data.object.sha,
  });
  console.log(`🌿 Created "${STOCK_BRANCH}" branch for the stock feed`);
}

// Canonical form of the feed's contents, for comparing against the published
// copy (key order and array order shouldn't count as a change).
function feedFingerprint(feed) {
  const prices = Object.entries(feed.prices || {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([[...feed.outOfStock].sort(), [...(feed.soldOutIds || [])].sort(), prices]);
}

// Returns false (and pushes nothing) when the published feed already has
// the same sold-out list and prices and is fresh enough.
async function pushStockFile(token, content) {
  await ensureStockBranch(token);
  const { sha, content: current } = await getStockFile(token);
  if (current && Array.isArray(current.outOfStock)) {
    const same = feedFingerprint(current) === feedFingerprint(content);
    const age = Date.now() - Date.parse(current.updated);
    if (same && age >= 0 && age < FEED_REFRESH_MS) return false;
  }
  await githubRequest('put', `https://api.github.com/repos/${GITHUB_REPO}/contents/${STOCK_FILE_PATH}`, token, {
    message: `Update stock feed (${content.outOfStock.length} sold out, ${Object.keys(content.prices).length} priced)`,
    content: Buffer.from(JSON.stringify(content, null, 2)).toString('base64'),
    branch: STOCK_BRANCH,
    sha: sha || undefined,
  });
  return true;
}

// The site's products.json as it is on main right now (the deployed copy
// here goes stale as soon as the catalog is republished).
async function getPublishedCatalog(token) {
  const res = await githubRequest('get', `https://api.github.com/repos/${GITHUB_REPO}/contents/${CATALOG_PATH}`, token, undefined, { ref: 'main' });
  const text = Buffer.from(res.data.content, 'base64').toString('utf8');
  return { sha: res.data.sha, text, products: JSON.parse(text) };
}

// Rebuilds products.json from the live listings and commits it to main when
// it changed. Returns the catalog to build the stock feed from, or null to
// keep using the current products.
async function refreshCatalog(token, listings) {
  let published;
  try {
    published = await getPublishedCatalog(token);
  } catch (e) {
    console.warn('⚠️  Catalog: could not read products.json from GitHub:', e.response?.data?.message || e.message);
    return null;
  }
  const today = new Date().toISOString().slice(0, 10);
  const { catalog, stats } = buildCatalog(published.products, listings, today, { normalizeTitle, mainImageId, decodeEntities });
  console.log(`🛍️  Catalog: ${catalog.length} products (${stats.kept} kept, ${stats.added} new, ${stats.held} recently sold out, ${stats.dropped} dropped)`);
  // Never let a bad run gut the shop.
  if (catalog.length < 20 || catalog.length < published.products.length * 0.5) {
    console.warn(`⚠️  Catalog: ${catalog.length} products vs ${published.products.length} published -- looks wrong, not publishing`);
    return null;
  }
  const text = JSON.stringify(catalog, null, 2) + '\n';
  if (text === published.text) return catalog;
  try {
    await githubRequest('put', `https://api.github.com/repos/${GITHUB_REPO}/contents/${CATALOG_PATH}`, token, {
      message: `Update shop catalog from Etsy (${catalog.length} products, ${stats.added} new, ${stats.dropped} removed)`,
      content: Buffer.from(text).toString('base64'),
      branch: 'main',
      sha: published.sha,
    });
    console.log('✅ Catalog pushed to docs/products.json on main');
  } catch (e) {
    console.warn('⚠️  Catalog: failed to push products.json:', e.response?.data?.message || e.message);
    return null; // the site still serves the old list, so the feed must match it
  }
  return catalog;
}

async function runStockSync() {
  if (!process.env.GITHUB_TOKEN) {
    console.warn('⚠️  Stock sync skipped: GITHUB_TOKEN not set');
    return;
  }

  console.log('📦 Checking Etsy stock status...');
  let products;
  try {
    products = JSON.parse(fs.readFileSync(PRODUCTS_PATH, 'utf8'));
  } catch (e) {
    console.warn('⚠️  Stock sync: could not read docs/products.json:', e.message);
    return;
  }

  let listings;
  let source;
  if (canUseEtsyApi()) {
    try {
      listings = await fetchActiveListings();
      source = 'Etsy API';
    } catch (e) {
      const detail = e.response?.data?.error || e.message;
      console.warn(`⚠️  Stock sync: Etsy API failed (${detail}), using EtsyListingsDownload.csv`);
    }
  } else {
    console.warn('⚠️  Stock sync: Etsy not connected (needs ETSY_API_KEY, ETSY_SHARED_SECRET and ETSY_REFRESH_TOKEN -- see scripts/etsy-auth.js), using EtsyListingsDownload.csv');
  }
  if (!listings) {
    try {
      listings = readListingsCsv();
      source = 'EtsyListingsDownload.csv';
    } catch (csvErr) {
      console.warn('⚠️  Stock sync: could not read EtsyListingsDownload.csv, skipping this run:', csvErr.message);
      return;
    }
  }

  // Sanity check: if the source came back suspiciously thin (a partial API
  // response, a truncated export, etc.),
  // refuse to publish a feed that would wrongly mark a huge chunk of the
  // catalog "sold out".
  const minExpected = Math.floor(products.length * 0.5);
  if (listings.length < minExpected) {
    console.warn(`⚠️  Stock sync: only found ${listings.length} active listings in ${source} (expected at least ${minExpected}) -- looks wrong, skipping this run`);
    return;
  }

  if (source === 'Etsy API') {
    const catalog = await refreshCatalog(process.env.GITHUB_TOKEN, listings);
    if (catalog) products = catalog;
  }

  const { outOfStock, soldOutIds, prices } = buildFeed(products, listings);
  console.log(`📦 Stock sync (${source}): ${outOfStock.length} of ${products.length} products look sold out, ${Object.keys(prices).length} priced`);

  const payload = { updated: new Date().toISOString(), outOfStock, soldOutIds, prices };

  try {
    const pushed = await pushStockFile(process.env.GITHUB_TOKEN, payload);
    console.log(pushed ? '✅ Stock feed pushed to the "stock" branch' : '✅ Stock feed unchanged, nothing to push');
  } catch (e) {
    console.warn('⚠️  Stock sync: failed to push feed:', e.response?.data?.message || e.message);
  }
}

module.exports = { runStockSync, etsyGet, normalizeTitle, readListingsCsv, buildFeed, mainImageId, fetchActiveListings, fetchActiveListingsRaw, canUseEtsyApi, decodeEntities };

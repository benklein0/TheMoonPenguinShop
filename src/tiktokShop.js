// src/tiktokShop.js
// Finds which TikTok Shop product to link on a TikTok post.
//
// TikTok Shop's products are kept in tiktok-shop/products.json, made from a
// Seller Center export by scripts/tiktok-shop-import.js. Etsy and TikTok
// titles differ, so the match scores shared words: the item type (pill case,
// mirror, keychain...) and the charm (bee, cat, moon...) count most.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'tiktok-shop', 'products.json');

// Words that say what kind of item it is. Synonyms share one key.
const TYPES = {
  pill: 'pill', pillbox: 'pill', medicine: 'pill', vitamin: 'pill', organizer: 'pill', dispenser: 'pill',
  mirror: 'mirror', compact: 'mirror',
  keychain: 'keychain', keyring: 'keychain', key: 'keychain',
  hook: 'hook', hanger: 'hook', holder: 'hook',
  charm: 'charm',
  wallet: 'wallet', cardholder: 'wallet',
  bracelet: 'bracelet', necklace: 'necklace', earrings: 'earrings', ring: 'ring',
};

// Words that appear in nearly every title and say nothing about which piece it is.
const STOP = new Set(('a an and the with for of on in to by your my our from or at as is it this that ' +
  'handmade hand made painted inlay inlaid resin brass metal stainless steel alloy ' +
  'case box storage container travel gift gifts women her him mom cute small little mini pocket ' +
  'compartment compartments day style new').split(' '));

function words(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .filter(Boolean);
}

// The first item word in a title says what it is ("Pill box ... with mirror"
// is a pill box), so that's the type compared.
function features(title, charms = []) {
  let type = null;
  const motifs = new Set();
  for (const w of words(title)) {
    if (TYPES[w]) type = type || TYPES[w];
    else if (!STOP.has(w) && (w.length > 2 || /^\d+$/.test(w))) motifs.add(w);
  }
  for (const c of charms) for (const w of words(c)) if (!STOP.has(w)) motifs.add(w);
  return { type, motifs };
}

function loadTikTokProducts() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(data.products) ? data.products : [];
  } catch {
    return [];
  }
}

// Score 0..1: same item type is worth half, shared charm/color words the rest.
function score(a, b) {
  const typeScore = a.type && b.type ? (a.type === b.type ? 0.5 : 0) : 0.25;
  const shared = [...a.motifs].filter(m => b.motifs.has(m)).length;
  const motifScore = a.motifs.size + b.motifs.size ? (0.5 * 2 * shared) / (a.motifs.size + b.motifs.size) : 0;
  return typeScore + motifScore;
}

const COLORS = new Set(('red pink blue green black white cream ivory gold silver purple lavender yellow ' +
  'orange turquoise teal mint brown navy coral peach rose clear').split(' '));
const colorsOf = f => [...f.motifs].filter(m => COLORS.has(m)).sort().join(',');

// Returns { product, score, exact } or null when nothing is close.
// exact: very close and the same colors (a pink and a blue version of the
// same design are different products).
// listingId: the Etsy listing number. TikTok products whose Seller SKU is
// ETSY-<that number> are the same piece, no guessing needed.
function matchTikTokProduct({ title, charm = [], listingId = null }, products = loadTikTokProducts()) {
  if (!products.length) return null;
  if (listingId) {
    // Two TikTok products can share a listing: prefer one that's switched on.
    const linked = products.filter(p => p.etsyListingId && String(p.etsyListingId) === String(listingId));
    const same = linked.find(p => !/^deactivated/i.test(p.status || '')) || linked[0];
    if (same) return { product: same, score: 1, exact: true };
  }
  if (!title) return null;
  const want = features(title, charm);
  let best = null;
  for (const p of products) {
    const s = score(want, features(p.title));
    if (!best || s > best.score) best = { product: p, score: s };
  }
  // Needs the same item type plus at least one shared charm/color word.
  if (!best || best.score < 0.55) return null;
  const exact = best.score >= 0.85 && colorsOf(want) === colorsOf(features(best.product.title));
  return { ...best, exact };
}

// The other direction: which Etsy catalog listing a TikTok product is, from
// its title (for TikTok products whose Seller SKU isn't ETSY-<listing>).
// Returns { item, score, exact } or null. exact is false when another
// listing scores about as well (two versions of one design), so a sold one
// isn't mistaken for its in-stock twin.
function matchEtsyListing(title, catalog) {
  // The same title, word for word, is that listing (TikTok copies were made from Etsy).
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const same = catalog.filter(c => norm(c.title) === norm(title));
  if (same.length === 1) return { item: same[0], score: 1, exact: true };
  const want = features(title);
  const scored = catalog.map(c => {
    const f = features(c.title, c.charm || []);
    return { item: c, score: score(want, f), sameColors: colorsOf(want) === colorsOf(features(c.title)) };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < 0.55) return null;
  const clear = !next || best.score - next.score >= 0.1;
  return { item: best.item, score: best.score, exact: best.score >= 0.85 && best.sameColors && clear };
}

// Etsy catalog products that have no close TikTok Shop product.
function missingFromTikTok(catalog, products = loadTikTokProducts()) {
  return catalog.filter(c => {
    const m = matchTikTokProduct({ title: c.title, charm: c.charm || [], listingId: c.listingId || c.id }, products);
    return !m || !m.exact;
  });
}

// A price as a number: "$35.00" -> 35.
const priceNumber = v => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

// TikTok Shop penalizes a video that shows a different price than the
// product it links. Reels show the Etsy price (on screen and in the caption),
// so before one goes to TikTok, the TikTok Shop product's price, as
// tiktok-shop/products.json last recorded it (scripts/tiktok-shop-sync.js
// writes it), must be the same. Returns { ok, reason }; not ok when the
// price can't be confirmed.
function tiktokPriceCheck({ title, listingUrl, price }, products = loadTikTokProducts()) {
  const shown = priceNumber(price);
  if (shown == null) return { ok: true, reason: 'the video shows no price' };
  const listingId = (String(listingUrl || '').match(/\/listing\/(\d+)/) || [])[1] || null;
  const match = matchTikTokProduct({ title, listingId }, products);
  if (!match) return { ok: true, reason: 'no TikTok Shop product to link, so no price to compare' };
  const p = match.product;
  const tt = (Array.isArray(p.prices) ? p.prices : [p.price]).map(priceNumber).filter(n => n != null);
  const name = `"${p.title}"`;
  const money = n => `$${n.toFixed(2)}`;
  if (!tt.length) return { ok: false, reason: `the TikTok Shop price of ${name} isn't recorded yet (run the TikTok Shop sync)` };
  if (tt.some(n => n !== shown)) return { ok: false, reason: `the video says ${money(shown)} but TikTok Shop has ${tt.map(money).join('/')} for ${name}` };
  return { ok: true, reason: `TikTok Shop price matches (${money(shown)})` };
}

module.exports = { matchTikTokProduct, matchEtsyListing, missingFromTikTok, loadTikTokProducts, features, tiktokPriceCheck, priceNumber };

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
    const same = products.find(p => p.etsyListingId && String(p.etsyListingId) === String(listingId));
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

// Etsy catalog products that have no close TikTok Shop product.
function missingFromTikTok(catalog, products = loadTikTokProducts()) {
  return catalog.filter(c => {
    const m = matchTikTokProduct({ title: c.title, charm: c.charm || [], listingId: c.listingId || c.id }, products);
    return !m || !m.exact;
  });
}

module.exports = { matchTikTokProduct, missingFromTikTok, loadTikTokProducts, features };

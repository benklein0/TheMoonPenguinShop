// src/stockCheck.js
// Is this piece still for sale? Every piece is one of a kind, so a reel can
// outlive the thing it shows: it may sell while the video is being made, or
// while a Moon Penguin video waits in the queue. The poster asks before it
// makes a video and again right before it posts one.
//
// Asks Etsy about that one listing. If Etsy's API can't answer, it uses the
// website's catalog (rebuilt from Etsy every hour), as long as that is recent.

const axios = require('axios');
const { canUseEtsyApi, etsyGet } = require('./stockSync');
const { matchTikTokProduct, loadTikTokProducts, priceNumber } = require('./tiktokShop');

const CATALOG_URL = 'https://themoonpenguinshop.com/products.json';
const CATALOG_MAX_DAYS = 2;

const etsyId = l => (String(l.listingUrl || '').match(/\/listing\/(\d+)/) || [])[1] || l._listingId || null;

async function fromEtsy(id) {
  if (!canUseEtsyApi()) return null;
  try {
    const { data: l } = await etsyGet(`/listings/${id}`, {});
    if (!l || !l.state) return null;
    const usd = l.price && l.price.divisor && (!l.price.currency_code || l.price.currency_code === 'USD');
    return { inStock: l.state === 'active' && l.quantity > 0, price: usd ? l.price.amount / l.price.divisor : null, source: 'Etsy' };
  } catch (e) {
    // Etsy answers 404 for a listing that no longer exists.
    if (e.response?.status === 404) return { inStock: false, price: null, source: 'Etsy' };
    console.warn(`⚠️  Etsy stock check failed (${e.response?.data?.error || e.message}), using the website's catalog`);
    return null;
  }
}

async function fromCatalog(id) {
  try {
    const { data } = await axios.get(CATALOG_URL, { timeout: 20000 });
    const items = Array.isArray(data) ? data : data.products;
    const newest = Math.max(...items.map(c => Date.parse(c.lastLive) || 0));
    if (Date.now() - newest > CATALOG_MAX_DAYS * 86400000) return null; // stopped updating
    // A listing can be in the catalog twice (an old sold copy): in stock wins.
    const same = items.filter(x => String(x.listingId || x.id) === String(id));
    const c = same.find(x => x.inStock) || same[0];
    // Not there at all: could be brand new, so that's no answer either way.
    return c ? { inStock: Boolean(c.inStock), price: priceNumber(c.price), source: 'the website catalog' } : null;
  } catch {
    return null;
  }
}

// { inStock: true | false | null (couldn't find out), price, source }
async function checkEtsyStock(listing) {
  const id = etsyId(listing);
  const found = id && ((await fromEtsy(id)) || (await fromCatalog(id)));
  return found || { inStock: null, price: null, source: null };
}

// Whether a reel may go to TikTok, given what checkEtsyStock just said:
// the piece must be confirmed in stock on Etsy, at the price the reel shows,
// and the TikTok Shop product it would link must not be switched off.
// Returns { ok, reason }.
function tiktokStockCheck(listing, stock, products = loadTikTokProducts()) {
  if (stock.inStock === false) return { ok: false, reason: 'it is sold out on Etsy' };
  if (stock.inStock !== true) return { ok: false, reason: "couldn't confirm it is in stock on Etsy" };
  const shown = priceNumber(listing.price);
  const now = priceNumber(stock.price);
  if (shown != null && now != null && shown !== now) {
    return { ok: false, reason: `the video says $${shown.toFixed(2)} but Etsy now says $${now.toFixed(2)}` };
  }
  const match = matchTikTokProduct({ title: listing.title, listingId: etsyId(listing) }, products);
  if (match && /^deactivated/i.test(match.product.status || '')) {
    return { ok: false, reason: `"${match.product.title}" is switched off in TikTok Shop (run the TikTok Shop sync if it's back in stock)` };
  }
  return { ok: true, reason: 'in stock on Etsy' };
}

module.exports = { checkEtsyStock, tiktokStockCheck };

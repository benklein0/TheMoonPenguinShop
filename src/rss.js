// src/rss.js
const RSSParser = require('rss-parser');
const axios = require('axios');
const parser = new RSSParser({
  customFields: {
    item: [
      'media:content',
      'media:thumbnail',
      'g:price',
      ['content:encoded', 'content'],
      'description'
    ]
  }
});

const { productClipStatus, loadVideoCache, saveVideoCache } = require('./etsyVideos');
const { canUseEtsyApi, fetchActiveListingsRaw, decodeEntities } = require('./stockSync');
// Etsy video lookups allowed per run for listings whose video status isn't
// known yet (see productClipStatus in etsyVideos.js).
const MAX_VIDEO_LOOKUPS = 30;
const SEEN_LIMIT = 1000;
// Etsy admin listings (reshipping fees, deposits, custom-order slots...)
// aren't products and should never become reels.
const NOT_A_PRODUCT = /re-?ship|shipping (cost|fee|upgrade)|custom order|deposit|reserved for|gift ?card|payment|balance due|additional cost/i;
const FEED_URL = 'https://www.etsy.com/shop/TheMoonPenguinShop/rss';
const DATA_FILE = './data/listings.json';
const fs = require('fs');

// Data structure:
// { posted: [id, ...], seen: [id, ...], apiSeeded: bool }
// posted = actually published to Instagram
// seen = appeared among the listings (to detect "new" vs "backlog")
// apiSeeded = the full Etsy listing set has been recorded in `seen` once

// Etsy's feed guid is the listing URL plus a timestamp that changes whenever
// the listing is edited or renewed, so key on the listing number instead.
// Older saved ids (full guids) are normalised the same way when read.
function listingKey(id) {
  const m = String(id || '').match(/\/listing\/(\d+)/);
  return m ? m[1] : id;
}

function loadData() {
  try {
    if (!fs.existsSync('./data')) fs.mkdirSync('./data', { recursive: true });
    if (!fs.existsSync(DATA_FILE)) return { posted: [], seen: [] };
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    data.posted = [...new Set((data.posted || []).map(listingKey))];
    data.seen = [...new Set((data.seen || []).map(listingKey))];
    return data;
  } catch { return { posted: [], seen: [] }; }
}

function saveData(data) {
  if (!fs.existsSync('./data')) fs.mkdirSync('./data', { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function getListingId(url) {
  const match = url.match(/\/listing\/(\d+)\//);
  return match ? match[1] : null;
}

async function scrapeImageFromListing(url) {
  console.log('   🔍 Fetching image...');

  // Attempt 1: Etsy open API (no auth needed for public listings)
  try {
    const listingId = getListingId(url);
    if (listingId) {
      const apiRes = await axios.get(
        `https://openapi.etsy.com/v3/application/listings/${listingId}/images`,
        { headers: { 'x-api-key': 'aias9ed2s4qvl1ynfggg7b6w' }, timeout: 8000 }
      );
      const imgUrl = apiRes.data?.results?.[0]?.url_fullxfull;
      if (imgUrl) { console.log('   ✅ Image found via Etsy API'); return imgUrl; }
    }
  } catch {}

  // Attempt 2: mobile scrape with google referer
  const userAgents = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  ];

  for (let attempt = 0; attempt < userAgents.length; attempt++) {
    try {
      const delay = 2000 + attempt * 3000 + Math.random() * 2000;
      await new Promise(r => setTimeout(r, delay));
      const res = await axios.get(url, {
        headers: {
          'User-Agent': userAgents[attempt],
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5',
          'Accept-Encoding': 'gzip, deflate, br',
          'Connection': 'keep-alive',
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'cross-site',
          'Referer': 'https://www.google.com/',
          'Cache-Control': 'max-age=0'
        },
        timeout: 15000
      });
      const ogMatch = res.data.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/);
      if (ogMatch) { console.log('   ✅ Image found via page scrape'); return ogMatch[1]; }
    } catch (e) {
      console.log(`   Attempt ${attempt + 1} failed (${e.message}), retrying...`);
    }
  }

  console.warn('   ⚠️  Could not fetch image after all attempts');
  return null;
}

async function scrapePriceFromListing(url) {
  try {
    const res = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Referer': 'https://www.google.com/'
      },
      timeout: 10000
    });
    const priceMatch = res.data.match(/<meta[^>]+property="product:price:amount"[^>]+content="([^"]+)"/);
    if (priceMatch) return `$${parseFloat(priceMatch[1]).toFixed(2)}`;
    const jsonLdMatch = res.data.match(/"price":\s*"?([\d.]+)"?/);
    if (jsonLdMatch) return `$${parseFloat(jsonLdMatch[1]).toFixed(2)}`;
    return null;
  } catch { return null; }
}

function itemToListing(item) {
  let imageUrl = null;

  // Try standard RSS image fields
  if (item['media:content']?.['$']?.url) imageUrl = item['media:content']['$'].url;
  else if (item['media:thumbnail']?.['$']?.url) imageUrl = item['media:thumbnail']['$'].url;
  else if (item.enclosure?.url) imageUrl = item.enclosure.url;

  // Try parsing image from description/content HTML (Etsy embeds <img> tags)
  if (!imageUrl) {
    const html = item.content || item['content:encoded'] || item.description || '';
    const imgMatch = html.match(/<img[^>]+src=["']([^"']+etsystatic[^"']+)["']/i);
    if (imgMatch) {
      // Upgrade to full resolution
      imageUrl = imgMatch[1].replace(/il_\d+xN/, 'il_fullxfull').replace(/il_\d+x\d+/, 'il_fullxfull');
    }
  }

  // Try link field - construct etsystatic URL from listing ID
  // Etsy CDN pattern: we can try to get the shop's images via a known pattern
  if (!imageUrl) {
    const listingIdMatch = (item.link || '').match(/\/listing\/(\d+)\//);
    if (listingIdMatch) {
      // Store listing ID for later use
      item._listingId = listingIdMatch[1];
    }
  }

  let price = null;
  // Try to get price from content HTML
  const html = item.content || item['content:encoded'] || item.description || '';
  const priceMatch = html.match(/\$([\d,]+\.\d{2})/);
  if (priceMatch) price = `$${priceMatch[1]}`;

  const title = item.title ? item.title.replace(/\s+by TheMoonPenguinShop$/, '').trim() : 'New Item';

  return {
    id: listingKey(item.guid || item.link),
    title,
    price,
    imageUrl,
    listingUrl: item.link,
    description: item.contentSnippet || '',
    pubDate: item.pubDate || null,
    _listingId: item._listingId || null
  };
}

// An active listing from the Etsy API, in the same shape as itemToListing.
function apiToListing(l) {
  const id = String(l.listing_id);
  const main = (l.images || []).slice().sort((a, b) => a.rank - b.rank)[0];
  let price = null;
  if (l.price && l.price.divisor) {
    const amount = (l.price.amount / l.price.divisor).toFixed(2);
    price = !l.price.currency_code || l.price.currency_code === 'USD' ? `$${amount}` : `${amount} ${l.price.currency_code}`;
  }
  const created = (l.original_creation_timestamp || l.created_timestamp || 0) * 1000;
  return {
    id,
    title: decodeEntities(l.title || 'New Item').replace(/\s+by TheMoonPenguinShop$/, '').trim(),
    price,
    imageUrl: main ? main.url_fullxfull || main.url_570xN || null : null,
    listingUrl: (l.url || `https://www.etsy.com/listing/${id}`).split('?')[0],
    description: decodeEntities(l.description || '').trim().slice(0, 1500),
    pubDate: created ? new Date(created).toUTCString() : null,
    _listingId: id,
    _created: created,
    // Only set when Etsy included the listing's videos in the response.
    _etsyHasVideo: Array.isArray(l.videos)
      ? l.videos.some(v => v.video_url && (v.video_state || 'active') === 'active')
      : undefined,
  };
}

// Every listing that's for sale right now, from the Etsy API, with its
// videos included when Etsy allows it (saves a lookup per listing).
async function fetchApiListings() {
  let raw;
  try {
    raw = await fetchActiveListingsRaw({ includes: ['Images', 'Videos'] });
  } catch (e) {
    if (e.response?.status !== 400) throw e;
    console.log('   Etsy refused to include videos in the listings, checking them one by one');
    raw = await fetchActiveListingsRaw({ includes: ['Images'] });
  }
  return raw
    .filter(l => l.state === 'active' && l.quantity > 0)
    .map(apiToListing);
}

// Each source returns the listings plus which are new and how to order them.
async function listingsFromApi(data) {
  const items = await fetchApiListings();
  if (!items.length) throw new Error('no active listings returned');
  const notSeen = items.filter(i => !data.seen.includes(i.id));
  // The first time the whole shop is read, `seen` only holds the RSS feed's
  // last few listings: count only listings made this past week as new, the
  // rest are backlog.
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const newIds = new Set((data.apiSeeded ? notSeen : notSeen.filter(i => i._created >= weekAgo)).map(i => i.id));
  data.apiSeeded = true;
  data.seen = [...new Set([...data.seen, ...items.map(i => i.id)])].slice(-SEEN_LIMIT);
  console.log(`📦 ${items.length} active Etsy listings (${newIds.size} new)`);
  return { items, newIds, byNewest: (a, b) => b._created - a._created, byOldest: (a, b) => a._created - b._created };
}

async function listingsFromRss(data) {
  console.log('📡 Fetching Etsy RSS feed...');
  const feed = await parser.parseURL(FEED_URL);
  const items = feed.items.map(itemToListing);
  const newIds = new Set(items.map(i => i.id).filter(id => !data.seen.includes(id)));
  data.seen = [...new Set([...data.seen, ...items.map(i => i.id)])].slice(-SEEN_LIMIT);
  // Feed order is newest first.
  const pos = new Map(items.map((i, n) => [i.id, n]));
  return { items, newIds, byNewest: (a, b) => pos.get(a.id) - pos.get(b.id), byOldest: (a, b) => pos.get(b.id) - pos.get(a.id) };
}

// Get next listing to post, from every active Etsy listing (the RSS feed
// only has the 10 most recent, so it's the fallback if the API fails):
// Priority 1 — listings new since last run, newest first
// Priority 2 — older unposted listings, oldest first
// Within that, listings with a product video come first; photo-only
// listings wait until none with a video are left.
// skip: ids to pass over this run (found sold out), without marking them posted.
async function getNextListing({ skip = new Set() } = {}) {
  const data = loadData();

  let source = null;
  if (canUseEtsyApi()) {
    try {
      source = await listingsFromApi(data);
    } catch (e) {
      const detail = e.response?.data?.error || e.message;
      console.warn(`⚠️  Etsy API listings failed (${detail}), using the RSS feed`);
    }
  } else {
    console.log('ℹ️  Etsy not signed in (ETSY_API_KEY, ETSY_SHARED_SECRET, ETSY_REFRESH_TOKEN), using the RSS feed');
  }
  const fromApi = !!source;
  if (!source) source = await listingsFromRss(data);
  const { items, newIds, byNewest, byOldest } = source;

  // Mark admin listings done so they can't block the queue.
  const skipped = items.filter(i => NOT_A_PRODUCT.test(i.title) && !data.posted.includes(i.id));
  if (skipped.length) {
    skipped.forEach(i => console.log(`⏭️  Skipping non-product listing: ${i.title}`));
    data.posted = [...data.posted, ...skipped.map(i => i.id)].slice(-500);
  }

  const unposted = items.filter(item => !data.posted.includes(item.id) && !skip.has(item.id));

  if (unposted.length === 0) {
    console.log(skip.size ? '💤 Nothing left to post that is in stock.' : '💤 All listings have already been posted.');
    saveData(data);
    return null;
  }

  const newListings = unposted.filter(i => newIds.has(i.id)).sort(byNewest);
  const backlog = unposted.filter(i => !newIds.has(i.id)).sort(byOldest);
  const ordered = [...newListings, ...backlog];

  const cache = loadVideoCache();
  const budget = { lookups: MAX_VIDEO_LOOKUPS };
  let candidate = null;
  let unknown = 0;
  for (const item of ordered) {
    const status = await productClipStatus(item, cache, budget);
    if (status === undefined) unknown++;
    if (status) { candidate = item; break; }
  }
  saveVideoCache(cache);
  if (!candidate) {
    candidate = ordered[0];
    console.log(unknown
      ? `🖼️  No product video found yet (${unknown} listings still to check on later runs), posting a photo reel`
      : '🖼️  No unposted listing has a product video, posting a photo reel');
  } else if (candidate !== ordered[0]) {
    console.log(`🎞️  Skipping ahead to a listing with a product video (${ordered[0].title} has none yet)`);
  }
  const isNew = newListings.includes(candidate);

  console.log(`${isNew ? '🆕 New listing' : '📦 Backlog listing'}: ${candidate.title}`);

  // Fetch image and price if missing
  if (!candidate.imageUrl) {
    candidate.imageUrl = await scrapeImageFromListing(candidate.listingUrl);
  }
  // The price shown in the video and caption must be Etsy's price right now.
  // API listings were just fetched; RSS feed text can lag behind a price
  // change, so read the price off the listing page itself.
  if (!fromApi || !candidate.price) {
    const live = await scrapePriceFromListing(candidate.listingUrl);
    if (live) {
      if (candidate.price && live !== candidate.price) console.log(`💲 Etsy price is now ${live} (feed said ${candidate.price})`);
      candidate.price = live;
    } else if (!fromApi) {
      console.log('💲 Could not confirm the current Etsy price, so the reel shows no price');
      candidate.price = null;
    }
  }

  saveData(data);
  return candidate;
}

// Call this after successfully posting to mark as posted
function markAsPosted(listingId) {
  const data = loadData();
  if (!data.posted.includes(listingId)) {
    data.posted = [...data.posted, listingId].slice(-500);
    saveData(data);
  }
}

// Every product for sale right now, with an image and price, without touching
// the posted/seen bookkeeping. Used by the penguin studio on the Mac.
async function getActiveListings() {
  let items = null;
  if (canUseEtsyApi()) {
    try {
      items = await fetchApiListings();
    } catch (e) {
      console.warn(`⚠️  Etsy API listings failed (${e.response?.data?.error || e.message}), using the RSS feed`);
    }
  }
  if (!items || !items.length) {
    const feed = await parser.parseURL(FEED_URL);
    items = feed.items.map(itemToListing);
  }
  items = items.filter(i => !NOT_A_PRODUCT.test(i.title));
  for (const i of items) {
    if (!i.imageUrl) i.imageUrl = await scrapeImageFromListing(i.listingUrl);
    if (!i.price) i.price = await scrapePriceFromListing(i.listingUrl);
  }
  return items.filter(i => i.imageUrl);
}

module.exports = { getNextListing, markAsPosted, getActiveListings };

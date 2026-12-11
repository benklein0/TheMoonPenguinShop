// src/etsyVideos.js
// Finds real product footage for a listing, so reels show the piece being
// handled instead of a zoom on a still photo. In order of preference:
//   1. videos/own/<listing_id>.(mp4|mov|m4v)  -- your own clips, committed to the repo
//   2. the listing's video on Etsy (Etsy API, needs ETSY_API_KEY + ETSY_SHARED_SECRET)
//   3. tiktok/videos/raw/<listing_id>.mp4     -- local copies from the TikTok script
// Returns a local file path, or null when the listing has no video (the
// caller then falls back to the photo reel).

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const ETSY_API = 'https://openapi.etsy.com/v3/application';
const OUTPUT_DIR = './tmp';
const OWN_DIR = path.join(__dirname, '..', 'videos', 'own');
const LOCAL_RAW_DIR = path.join(__dirname, '..', 'tiktok', 'videos', 'raw');

function listingIdOf(listing) {
  const m = /\/listing\/(\d+)/.exec(listing.listingUrl || listing.id || '');
  return m ? m[1] : listing._listingId || null;
}

function findLocal(dir, id) {
  for (const ext of ['mp4', 'mov', 'MOV', 'm4v']) {
    const p = path.join(dir, `${id}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function fetchEtsyVideoUrl(id) {
  const { ETSY_API_KEY, ETSY_SHARED_SECRET } = process.env;
  if (!ETSY_API_KEY) return null;
  const key = ETSY_SHARED_SECRET ? `${ETSY_API_KEY}:${ETSY_SHARED_SECRET}` : ETSY_API_KEY;
  const res = await axios.get(`${ETSY_API}/listings/${id}/videos`, {
    headers: { 'x-api-key': key }, timeout: 15000,
  });
  const v = (res.data?.results || []).find(x => x.video_url && (x.video_state || 'active') === 'active');
  return v ? v.video_url : null;
}

async function getProductClip(listing) {
  const id = listingIdOf(listing);
  if (!id) return null;

  const own = findLocal(OWN_DIR, id);
  if (own) { console.log(`🎞️  Using your own clip: ${path.basename(own)}`); return own; }

  try {
    const url = await fetchEtsyVideoUrl(id);
    if (url) {
      if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const dest = path.join(OUTPUT_DIR, 'product_clip.mp4');
      const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000 });
      fs.writeFileSync(dest, Buffer.from(res.data));
      console.log('🎞️  Using the listing video from Etsy');
      return dest;
    }
  } catch (e) {
    console.warn(`⚠️  Etsy video lookup failed (${e.response?.status || e.message}), checking local copies`);
  }

  const local = findLocal(LOCAL_RAW_DIR, id);
  if (local) { console.log(`🎞️  Using local Etsy clip: ${path.basename(local)}`); return local; }

  console.log('🖼️  No product video for this listing, using the photo reel');
  return null;
}

// Quick check, without downloading, for picking which listing to post next.
// An Etsy API error counts as "no video" so a lookup problem never blocks posting.
async function hasProductClip(listing) {
  const id = listingIdOf(listing);
  if (!id) return false;
  if (findLocal(OWN_DIR, id)) return true;
  try {
    if (await fetchEtsyVideoUrl(id)) return true;
  } catch {
    // fall through to the local copies
  }
  return Boolean(findLocal(LOCAL_RAW_DIR, id));
}

module.exports = { getProductClip, hasProductClip, listingIdOf };

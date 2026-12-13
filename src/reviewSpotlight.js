// src/reviewSpotlight.js
// "Customer review of the week" -- prefers a fresh, real review scraped
// straight off the shop's live Etsy reviews page (no API access for this;
// see etsyReviews.js), falling back to the static reviews.json seed data if
// the scrape fails or turns up nothing. Cycles through whichever pool is in
// play so the same review doesn't repeat until everyone's had a turn, then
// starts over. State is runtime-only (data/featured_reviews.json,
// uncommitted), same tolerance-for-rare-repeats tradeoff as the rest of
// this project's local state files.
const fs = require('fs');
const path = require('path');
const { getAllReviews } = require('./reviews');
const { scrapeReviews } = require('./etsyReviews');

const STATE_FILE = path.join(process.cwd(), 'data', 'featured_reviews.json');

function reviewKey(review) {
  return `${review.author}::${review.text}`;
}

function loadFeatured() {
  try {
    if (!fs.existsSync(STATE_FILE)) return [];
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveFeatured(featured) {
  const dir = path.dirname(STATE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(featured, null, 2));
}

// Picks the next 5-star review to spotlight -- live-scraped reviews first,
// the static reviews.json seed data if scraping comes up empty. Returns
// null only if neither source has any 5-star reviews at all.
async function getNextReviewToFeature() {
  let pool = [];
  try {
    const scraped = await scrapeReviews();
    pool = scraped.filter(r => r.stars === 5);
  } catch (err) {
    console.warn('⚠️  Etsy review scrape threw unexpectedly (non-fatal):', err.message);
  }

  if (pool.length === 0) {
    console.log('ℹ️  No live-scraped reviews available, falling back to reviews.json');
    pool = getAllReviews().filter(r => r.stars === 5);
  }
  if (pool.length === 0) return null;

  let featured = loadFeatured();
  let candidates = pool.filter(r => !featured.includes(reviewKey(r)));

  if (candidates.length === 0) {
    // Everyone's had a turn -- start the cycle over.
    featured = [];
    candidates = pool;
  }

  const pick = candidates[Math.floor(Math.random() * candidates.length)];
  featured.push(reviewKey(pick));
  saveFeatured(featured);
  return pick;
}

module.exports = { getNextReviewToFeature };

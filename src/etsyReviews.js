// src/etsyReviews.js
// Scrapes real, current reviews straight off the shop's public Etsy reviews
// page. There's no API access for this (the Etsy Reviews API needs an
// approved app -- see the note in reviewSpotlight.js), so this uses the same
// technique rss.js already uses successfully for listing pages: a plain GET
// with a mobile user-agent and a Google referer, then regex extraction
// against the known review-item markup (verified against a real captured
// copy of the page -- see test_etsy_reviews_parser.js).
//
// Intentionally read-only and best-effort: if Etsy changes its markup or
// blocks the request, this returns an empty array rather than throwing, so
// callers can fall back to the static reviews.json seed data.
const axios = require('axios');

const REVIEWS_URL = 'https://www.etsy.com/shop/TheMoonPenguinShop/reviews';

const USER_AGENTS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
];

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function upgradeImageResolution(url) {
  if (!url) return url;
  return url.replace(/il_\d+x\d+\./, 'il_fullxfull.');
}

// Parses one shop reviews page's worth of <div class="review-item"> blocks
// out of the raw HTML. Exported separately from the network fetch so the
// parsing logic can be tested against a saved copy of the real page without
// hitting Etsy at all.
function parseReviewsHtml(html) {
  const chunks = html.split('<div class="review-item">').slice(1);
  const reviews = [];

  for (const chunk of chunks) {
    const authorMatch = chunk.match(/ref=shop_review"[^>]*>([^<]+)<\/a>\s*on\s*([^<\n]+)/);
    const starsMatch = chunk.match(/screen-reader-only">(\d+) out of 5 stars/);
    const textMatch = chunk.match(/class="prose wt-break-word wt-m-xs-0">([\s\S]*?)<\/p>/);
    if (!authorMatch || !starsMatch || !textMatch) continue; // malformed/unexpected chunk -- skip rather than guess

    const text = decodeEntities(textMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
    if (!text) continue;

    let author = decodeEntities(authorMatch[1]);
    if (author.toLowerCase() === 'etsy buyer') author = 'a verified buyer';

    const listingMatch = chunk.match(/href="(\/listing\/\d+\/[^"?]*)\?ref=shop_review"[^>]*aria-label="([^"]*)"/);
    const imgMatch = chunk.match(/listing-image[^>]*src="([^"]+)"/);

    reviews.push({
      author,
      text,
      stars: parseInt(starsMatch[1], 10),
      date: authorMatch[2].trim(),
      listingUrl: listingMatch ? `https://www.etsy.com${listingMatch[1]}` : null,
      productTitle: listingMatch ? decodeEntities(listingMatch[2]) : null,
      imageUrl: imgMatch ? upgradeImageResolution(imgMatch[1]) : null,
    });
  }

  return reviews;
}

// Fetches page 1 of the shop's public reviews and returns parsed review
// objects, newest first (Etsy's own default sort). Returns [] on any
// failure -- network error, unexpected markup, everything -- so this never
// blocks a post from going out; callers fall back to reviews.json.
async function scrapeReviews() {
  for (let attempt = 0; attempt < USER_AGENTS.length; attempt++) {
    try {
      const res = await axios.get(REVIEWS_URL, {
        headers: {
          'User-Agent': USER_AGENTS[attempt],
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://www.google.com/',
        },
        timeout: 15000,
      });
      const reviews = parseReviewsHtml(res.data);
      if (reviews.length > 0) {
        console.log(`🔍 Scraped ${reviews.length} live reviews from Etsy`);
        return reviews;
      }
      console.warn(`⚠️  Etsy reviews page fetched but no reviews parsed out of it (attempt ${attempt + 1})`);
    } catch (err) {
      console.warn(`⚠️  Could not scrape Etsy reviews (attempt ${attempt + 1}, non-fatal):`, err.message);
    }
  }
  return [];
}

module.exports = { scrapeReviews, parseReviewsHtml };

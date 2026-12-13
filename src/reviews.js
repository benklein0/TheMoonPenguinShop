// src/reviews.js
// Shared review loading -- used by caption.js (weaving a quote into regular
// product captions) and reviewSpotlight.js (the weekly "review of the week"
// feature) so there's one place that knows where reviews.json lives.
const fs = require('fs');
const path = require('path');

function getAllReviews() {
  try {
    const reviewsPath = path.join(process.cwd(), 'reviews.json');
    return JSON.parse(fs.readFileSync(reviewsPath, 'utf8'));
  } catch {
    return [];
  }
}

function getRandomFiveStarReview() {
  const fiveStars = getAllReviews().filter(r => r.stars === 5);
  if (fiveStars.length === 0) return null;
  return fiveStars[Math.floor(Math.random() * fiveStars.length)];
}

module.exports = { getAllReviews, getRandomFiveStarReview };

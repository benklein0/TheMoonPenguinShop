// src/penguin.js
// The queue of Moon Penguin videos made on the Mac by studio/penguin.js:
// videos/penguin/<listing_id>.mp4 + .json (listing, script). The pipeline
// posts at most one every PENGUIN_MIN_HOURS (default 20, so about one a day),
// oldest first, as an extra post: the listing's own reel is unaffected.
// POST_PENGUIN=false turns it off.

const fs = require('fs');
const path = require('path');
const { readState, writeState } = require('./state');

const QUEUE_DIR = path.join(__dirname, '..', 'videos', 'penguin');

function penguinEnabled() {
  return process.env.POST_PENGUIN !== 'false';
}

function queuedPenguinVideos() {
  if (!fs.existsSync(QUEUE_DIR)) return [];
  const posted = new Set(readState('penguin_posted', []));
  return fs.readdirSync(QUEUE_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const id = f.replace(/\.json$/, '');
      const file = path.join(QUEUE_DIR, `${id}.mp4`);
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(QUEUE_DIR, f), 'utf8'));
        return fs.existsSync(file) ? { id, file, meta } : null;
      } catch {
        return null;
      }
    })
    // Mac test-voice videos are for checking the look, never for posting.
    .filter(v => v && !posted.has(v.id) && v.meta.voice !== 'mac' && v.meta.listing)
    .sort((a, b) => String(a.meta.createdAt).localeCompare(String(b.meta.createdAt)));
}

// The next penguin video to post now, or null when none is due.
// inStock(listing) says whether the piece can still be bought: videos of
// sold pieces are passed over but stay queued, in case it's relisted.
async function nextPenguinVideo(inStock = async () => true) {
  if (!penguinEnabled()) return null;
  const hours = parseFloat(process.env.PENGUIN_MIN_HOURS || '20');
  const last = readState('penguin_last_posted_at', null);
  if (last && Date.now() - Date.parse(last) < hours * 3600 * 1000) return null;
  for (const v of queuedPenguinVideos()) {
    if (await inStock(v.meta.listing)) return v;
    console.log(`⏭️  Moon Penguin video waits, sold out on Etsy: ${v.meta.listing.title}`);
  }
  return null;
}

function markPenguinPosted(id) {
  const posted = readState('penguin_posted', []);
  if (!posted.includes(id)) writeState('penguin_posted', [...posted, id].slice(-500));
  writeState('penguin_last_posted_at', new Date().toISOString());
}

module.exports = { nextPenguinVideo, markPenguinPosted, queuedPenguinVideos, penguinEnabled };

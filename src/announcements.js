// src/announcements.js
// Celebration-post queue: restocks, sales milestones, shoutouts -- anything
// that isn't tied to picking the next Etsy listing off the RSS feed. There's
// no API signal for any of this (the public feed has no sales-count or
// restock event), so this is intentionally simple and human-fed: whenever
// something happens, an entry gets added to data/announcements.json (see
// the shape below), and the pipeline posts the oldest un-posted one next,
// ahead of the regular listing rotation.
//
// data/announcements.json is committed to git -- it's the queue you (or
// Claude, on your behalf) edit. "Posted" tracking lives in a separate,
// UNCOMMITTED runtime file (data/announcements_state.json), the same
// pattern rss.js already uses for data/listings.json -- so a rare redeploy
// right between "posted" and "tracked" could in theory cause one repost,
// but never a lost announcement.
//
// Each queue entry looks like:
// {
//   "id": "restock-bee-pillbox-2026-09",      // unique, stable string
//   "type": "restock",                          // "restock" | "milestone" | "shoutout"
//   "headline": "Just Restocked!",               // big text on the video
//   "body": "The gold bee pill box is back.",   // supporting detail/quote
//   "imageUrl": "https://...jpg",                // optional -- product photo
//   "listingUrl": "https://etsy.com/listing/..." // optional -- for Pinterest + the link-sticker reminder email
// }

const fs = require('fs');
const path = require('path');

const QUEUE_FILE = path.join(process.cwd(), 'data', 'announcements.json');
const STATE_FILE = path.join(process.cwd(), 'data', 'announcements_state.json');

function loadQueue() {
  try {
    if (!fs.existsSync(QUEUE_FILE)) return [];
    return JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return { posted: [] };
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { posted: [] };
  }
}

function saveState(state) {
  const dir = path.dirname(STATE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// Returns the oldest queued announcement that hasn't been posted yet, or null.
function getNextAnnouncement() {
  const queue = loadQueue();
  const state = loadState();
  return queue.find(a => a && a.id && !state.posted.includes(a.id)) || null;
}

function markAnnouncementPosted(id) {
  const state = loadState();
  if (!state.posted.includes(id)) {
    state.posted = [...state.posted, id].slice(-200);
    saveState(state);
  }
}

module.exports = { getNextAnnouncement, markAnnouncementPosted };

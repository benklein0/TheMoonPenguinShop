#!/usr/bin/env node
// scripts/tiktok-send-test.js
// Sends one video to the signed-in TikTok account's inbox, the same way the
// poster does after making a reel (src/tiktok.js). For trying the TikTok
// connection, and for recording the app-review demo.
//
//   TIKTOK_CLIENT_KEY=... TIKTOK_CLIENT_SECRET=... \
//     node scripts/tiktok-send-test.js videos/penguin/<some reel>.mp4
//
// Uses the sign-in saved by `node scripts/tiktok-auth.js --save` (or a
// TIKTOK_REFRESH_TOKEN). Values given like that win over .env, so the
// sandbox keys can be used without touching it.

require('dotenv').config();
const fs = require('fs');
const { sendToTikTokInbox, tiktokEnabled } = require('../src/tiktok');

const video = process.argv[2];
if (!video || !fs.existsSync(video)) {
  console.error('Usage: node scripts/tiktok-send-test.js <video.mp4>');
  process.exit(1);
}
if (!tiktokEnabled()) {
  console.error('Needs TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET and TIKTOK_REFRESH_TOKEN (run scripts/tiktok-auth.js first).');
  process.exit(1);
}
sendToTikTokInbox(video)
  .then(() => console.log('Open TikTok on your phone: the video is waiting in your inbox notifications.'))
  .catch(e => { console.error(e.message); process.exit(1); });

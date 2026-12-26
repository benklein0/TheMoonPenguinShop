#!/usr/bin/env node
// scripts/buffer-tiktok.js
// Sets up and tries automatic TikTok posting (src/tiktokAutopost.js).
//
//   node scripts/buffer-tiktok.js               lists your Buffer accounts and their IDs
//   node scripts/buffer-tiktok.js <video.mp4>   saves that video as a DRAFT in
//                                               Buffer; nothing is posted
//
// Needs BUFFER_API_KEY in .env, and BUFFER_TIKTOK_CHANNEL_ID for the second.

require('dotenv').config();
const fs = require('fs');
const { listChannels, postToTikTok } = require('../src/tiktokAutopost');

(async () => {
  if (!process.env.BUFFER_API_KEY) throw new Error('Add BUFFER_API_KEY to .env first (Buffer -> Settings -> API).');
  const video = process.argv[2];
  if (!video) {
    const channels = await listChannels();
    if (!channels.length) console.log('No accounts connected in Buffer yet.');
    for (const c of channels) console.log(`${c.service.padEnd(10)} ${c.displayName || c.name}${c.service === 'tiktok' ? `   BUFFER_TIKTOK_CHANNEL_ID=${c.id}` : ''}`);
    return;
  }
  if (!fs.existsSync(video)) throw new Error(`No such file: ${video}`);
  if (!process.env.BUFFER_TIKTOK_CHANNEL_ID) throw new Error('Add BUFFER_TIKTOK_CHANNEL_ID to .env first (run this with no video to see it).');
  await postToTikTok(video, { caption: 'Test draft. Link in bio.', draft: true });
  console.log('✅ Saved as a draft in Buffer. Nothing was posted.');
})().catch(e => { console.error(e.response?.data?.errors?.[0]?.message || e.message); process.exit(1); });

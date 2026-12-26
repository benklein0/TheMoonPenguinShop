// src/index.js
require('dotenv').config();
const cron = require('node-cron');
const { getNextListing, markAsPosted } = require('./rss');
const { generateCaption } = require('./caption');
const { generateVoiceoverScript, generateVoiceover, OFF_PLATFORM_RE } = require('./voiceover');
const { createReel, createVoiceoverReel, createClipReel, cleanup } = require('./video');
const { uploadReel, checkTrendingAudio, uploadToCloudinary, deleteFromCloudinary } = require('./instagram');
const { postFacebookReel, facebookEnabled } = require('./facebook');
const { getProductClip } = require('./etsyVideos');
const { postYouTubeShort, youtubeEnabled } = require('./youtube');
const { sendToTikTokInbox, tiktokEnabled } = require('./tiktok');
const { handoffEnabled, keepForHandoff, sendHandoff } = require('./tiktokHandoff');
const { tiktokPriceCheck } = require('./tiktokShop');
const { checkEtsyStock, tiktokStockCheck } = require('./stockCheck');
const { autopostEnabled, autopostDue, countAutopost, bioScript, autopostCaption, postToTikTok, BIO_RE, SCREEN_CTA } = require('./tiktokAutopost');
const { getTrendingTags } = require('./hashtags');
const { createPin } = require('./pinterest');
const { runStockSync } = require('./stockSync');
const { nextPenguinVideo, markPenguinPosted } = require('./penguin');
const path = require('path');
const fs = require('fs');

const REQUIRED_ENV = ['IG_ACCESS_TOKEN', 'IG_USER_ID', 'ANTHROPIC_API_KEY', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`❌ Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

// Track which reel type to use next (alternates each post)
const REEL_TYPE_FILE = './data/reel_type.json';

function getNextReelType() {
  try {
    if (!fs.existsSync('./data')) fs.mkdirSync('./data', { recursive: true });
    if (!fs.existsSync(REEL_TYPE_FILE)) return 'standard';
    const data = JSON.parse(fs.readFileSync(REEL_TYPE_FILE, 'utf8'));
    return data.next || 'standard';
  } catch { return 'standard'; }
}

function setNextReelType(current) {
  const next = current === 'standard' ? 'voiceover' : 'standard';
  fs.writeFileSync(REEL_TYPE_FILE, JSON.stringify({ next }));
}

// Post 3x/day, every day: 9am, 1pm, 5pm Eastern Time.
// These are written in *local* Eastern time and paired with
// { timezone: 'America/New_York' } below, so node-cron handles the
// EST/EDT switch automatically -- no manual UTC math, no drifting an
// hour off twice a year.
const POST_TIMES = [
  { cron: '0 9 * * *',  label: '9:00 AM ET' },
  { cron: '0 13 * * *', label: '1:00 PM ET' },
  { cron: '0 17 * * *', label: '5:00 PM ET' },
];

// Every hour (at :30, clear of the on-the-hour posts), check which listings
// have actually sold out on Etsy (see stockSync.js for why this exists at all).
const STOCK_SYNC_CRON = '30 * * * *';

// Uploads a finished reel and posts it everywhere that's set up: Instagram
// (Reel + Story), then Facebook, YouTube, the TikTok handoff and Pinterest.
// tiktok: false for a video that says "link in bio" or names a website (older
// queued videos): TikTok Shop penalizes those, so it skips TikTok.
async function publishReel({ listing, caption, videoPath, audioMode, pin = true, tiktok = true, onInstagramPosted = null }) {
  // Making the video takes minutes and these are one of a kind: ask again.
  const stock = await checkEtsyStock(listing);
  if (stock.inStock === false) {
    console.log(`🚫 Not posting, sold out on Etsy: ${listing.title}`);
    return false;
  }
  console.log(stock.inStock ? `✅ In stock (checked with ${stock.source})` : '⚠️  Could not confirm stock');

  // Upload once; Instagram and Facebook both fetch the same URL.
  const upload = await uploadToCloudinary(videoPath);
  let keepUpload = false;
  try {
    // Standard reels: trending song replaces the baked-in music.
    // Voiceover reels: trending song plays quietly underneath the narration.
    await uploadReel(videoPath, caption, { audioMode, publicUrl: upload.publicUrl });
    if (onInstagramPosted) onInstagramPosted();

    // Facebook only after Instagram succeeds, so a retry of a failed
    // Instagram post can't double-post to Facebook.
    if (facebookEnabled()) {
      try {
        await postFacebookReel(upload.publicUrl, caption);
      } catch (fbErr) {
        console.warn(`⚠️  ${fbErr.message} (non-fatal)`);
      }
    }

    // YouTube Shorts uploads the rendered file directly (same rule: only
    // after Instagram succeeds).
    if (youtubeEnabled()) {
      try {
        await postYouTubeShort(videoPath, { title: listing.title, caption });
      } catch (ytErr) {
        console.warn(`⚠️  ${ytErr.message} (non-fatal)`);
      }
    }

    // TikTok: drafts straight to the TikTok inbox when that's connected;
    // otherwise (or if it fails) keep the uploaded video for you to save
    // to your phone. Either way, email the caption.
    const stockCheck = tiktokStockCheck(listing, stock);
    const priceCheck = tiktokPriceCheck(listing);
    if (autopostEnabled()) {
      console.log('🎵 No TikTok draft: automatic TikTok posts are on');
    } else if (!tiktok && (handoffEnabled() || tiktokEnabled())) {
      console.log('🎵 Skipping TikTok: this video points off TikTok ("link in bio" / website), which TikTok Shop penalizes');
    } else if (!stockCheck.ok && (handoffEnabled() || tiktokEnabled())) {
      console.log(`🎵 Skipping TikTok: ${stockCheck.reason}`);
    } else if (!priceCheck.ok && (handoffEnabled() || tiktokEnabled())) {
      console.log(`🎵 Skipping TikTok: ${priceCheck.reason}. TikTok Shop penalizes a video whose price differs from the shop's.`);
    } else if (handoffEnabled() || tiktokEnabled()) {
      let inInbox = false;
      if (tiktokEnabled()) {
        try {
          await sendToTikTokInbox(videoPath);
          inInbox = true;
        } catch (ttErr) {
          console.warn(`⚠️  ${ttErr.message} (falling back to the video link)`);
        }
      }
      if (!inInbox && handoffEnabled()) {
        await keepForHandoff(upload.publicId);
        keepUpload = true;
      }
      if (inInbox || keepUpload) {
        await sendHandoff({ title: listing.title, videoUrl: upload.publicUrl, listingUrl: listing.listingUrl, caption, inInbox });
      }
    }
  } finally {
    if (!keepUpload) await deleteFromCloudinary(upload.publicId);
  }

  // Post to Pinterest if configured
  if (pin && (process.env.PINTEREST_ACCESS_TOKEN || process.env.PINTEREST_REFRESH_TOKEN) && process.env.PINTEREST_BOARD_ID) {
    try {
      await createPin(listing, caption);
    } catch (pinErr) {
      console.warn('⚠️  Pinterest post failed (non-fatal):', pinErr.message);
    }
  }
  return true;
}

// Automatic TikTok posts (tiktokAutopost.js), which replace the drafts.
// makeVideo() returns the "link in bio" version of the reel. Never
// throws: the reel is already up everywhere else by now.
async function autopostTikTok({ listing, caption, aiVoice, makeVideo }) {
  if (!autopostDue()) return;
  let videoPath = null;
  try {
    videoPath = await makeVideo();
    // Nothing is sold in TikTok Shop any more, so its product list doesn't matter.
    const check = tiktokStockCheck(listing, await checkEtsyStock(listing), []);
    if (!check.ok) {
      console.log(`🎵 Not auto-posting to TikTok: ${check.reason}`);
      return;
    }
    await postToTikTok(videoPath, { caption: autopostCaption(caption), aiVoice, onCreated: countAutopost });
  } catch (err) {
    console.warn(`⚠️  ${err.message} (non-fatal)`);
  } finally {
    if (videoPath && fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
  }
}

// A queued Moon Penguin video (made on the Mac by studio/penguin.js), posted
// as an extra post about a listing.
async function runPenguinPost(item) {
  const { listing } = item.meta;
  console.log(`🐧 Moon Penguin video: ${listing.title}`);
  // cleanup() deletes the file it's given, so post a copy, not the queued one.
  if (!fs.existsSync('./tmp')) fs.mkdirSync('./tmp', { recursive: true });
  const videoPath = path.join('./tmp', `penguin_${item.id}.mp4`);
  fs.copyFileSync(item.file, videoPath);
  try {
    const caption = await generateCaption(listing);
    // Pinterest is skipped: it would pin the same product photo again.
    // Videos rendered before the TikTok Shop rule say "link in bio".
    const tiktok = !OFF_PLATFORM_RE.test(item.meta.script || '');
    const posted = await publishReel({
      listing, caption, videoPath, audioMode: 'under', pin: false, tiktok,
      onInstagramPosted: () => markPenguinPosted(item.id),
    });
    if (posted) console.log(`\n🎉 Successfully posted Moon Penguin video: ${listing.title}`);
    // These are already rendered, so only the ones that say "link in bio" fit.
    if (posted && BIO_RE.test(item.meta.script || '')) {
      await autopostTikTok({
        listing, caption, aiVoice: true,
        makeVideo: async () => {
          const copy = path.join('./tmp', `penguin_${item.id}_bio.mp4`);
          fs.copyFileSync(item.file, copy);
          return copy;
        },
      });
    }
  } catch (err) {
    console.error('\n❌ Moon Penguin post failed:', err.message);
    if (err.response) console.error('API response:', JSON.stringify(err.response.data, null, 2));
  } finally {
    cleanup(videoPath);
  }
}

async function runPipeline() {
  console.log('\n🐧 MoonPenguinPoster — Starting pipeline run');
  console.log(`⏰ ${new Date().toISOString()}`);

  // About once a day, a slot goes to the next queued Moon Penguin video.
  const penguin = await nextPenguinVideo(async l => (await checkEtsyStock(l)).inStock !== false);
  if (penguin) {
    await runPenguinPost(penguin);
    return;
  }

  let listing = null;
  let videoPath = null;
  const reelType = getNextReelType();
  console.log(`🎬 Reel type: ${reelType}`);

  try {
    // Pass over anything that has just sold (up to 10 tries).
    const sold = new Set();
    for (let i = 0; i < 10; i++) {
      listing = await getNextListing({ skip: sold });
      if (!listing || (await checkEtsyStock(listing)).inStock !== false) break;
      console.log(`⏭️  Sold out on Etsy, trying the next one: ${listing.title}`);
      sold.add(listing.id);
      listing = null;
    }
    if (!listing) {
      console.log('💤 Nothing to post. Skipping.');
      return;
    }

    if (!listing.imageUrl) {
      console.warn(`⚠️  No image found for: ${listing.title} — skipping`);
      markAsPosted(listing.id);
      return;
    }

    const caption = await generateCaption(listing);
    console.log('\n📝 Caption preview:\n', caption.substring(0, 150) + '...\n');

    // Prefer real footage of the piece (the Etsy listing video). Those reels
    // always get a voiceover with synced captions when ElevenLabs is set up.
    // Listings without a video keep the photo reels, alternating standard
    // and voiceover as before.
    let audioMode;
    let voScript = null; // set when the reel has a voiceover
    const clipPath = await getProductClip(listing);
    if (clipPath) {
      let voiceoverPath = null;
      let script = '';
      if (process.env.ELEVENLABS_API_KEY) {
        try {
          script = await generateVoiceoverScript(listing);
          voiceoverPath = await generateVoiceover(script);
        } catch (voErr) {
          console.warn('⚠️  Voiceover failed, making a text + music video reel instead:', voErr.message);
        }
      }
      videoPath = await createClipReel(listing, clipPath, { voiceoverPath, script });
      audioMode = voiceoverPath ? 'under' : 'replace';
      if (voiceoverPath) voScript = script;
    } else {
      if (reelType === 'voiceover' && process.env.ELEVENLABS_API_KEY) {
        // Voiceover ad reel — fall back to standard if it fails
        try {
          const script = await generateVoiceoverScript(listing);
          const voiceoverPath = await generateVoiceover(script);
          videoPath = await createVoiceoverReel(listing, voiceoverPath);
          voScript = script;
        } catch (voErr) {
          console.warn('⚠️  Voiceover failed, falling back to standard reel:', voErr.message);
          videoPath = await createReel(listing);
        }
      } else {
        // Standard text overlay reel
        videoPath = await createReel(listing);
      }
      audioMode = reelType === 'standard' ? 'replace' : 'under';
      setNextReelType(reelType);
    }

    const posted = await publishReel({ listing, caption, videoPath, audioMode });
    if (!posted) return;

    markAsPosted(listing.id);
    console.log(`\n🎉 Successfully posted: ${listing.title} (${clipPath ? 'product video' : reelType} reel)`);

    await autopostTikTok({
      listing, caption, aiVoice: Boolean(voScript),
      makeVideo: async () => {
        console.log('🎬 Making the "link in bio" version for TikTok...');
        const script = voScript ? bioScript(voScript) : '';
        const voiceoverPath = script ? await generateVoiceover(script) : null;
        if (clipPath) return createClipReel(listing, clipPath, { voiceoverPath, script, cta: SCREEN_CTA });
        if (voiceoverPath) return createVoiceoverReel(listing, voiceoverPath, { cta: SCREEN_CTA });
        return createReel(listing, { cta: SCREEN_CTA });
      },
    });

  } catch (err) {
    console.error('\n❌ Pipeline error:', err.message);
    if (err.response) {
      console.error('API response:', JSON.stringify(err.response.data, null, 2));
    }
  } finally {
    if (videoPath) cleanup(videoPath);
  }
}

POST_TIMES.forEach(({ cron: cronTime, label }) => {
  cron.schedule(cronTime, () => {
    console.log(`\n⏰ Scheduled trigger: ${label}`);
    runPipeline();
  }, { timezone: 'America/New_York' });
  console.log(`📅 Scheduled: ${label} (${cronTime})`);
});

cron.schedule(STOCK_SYNC_CRON, () => {
  console.log('\n⏰ Scheduled trigger: stock sync (hourly)');
  runStockSync().catch(e => console.warn('Stock sync error:', e.message));
}, { timezone: 'America/New_York' });
console.log(`📅 Scheduled: stock sync (hourly at :30) (${STOCK_SYNC_CRON})`);

console.log(`🎵 Automatic TikTok posts: ${autopostEnabled() ? 'on' : 'off'}`);
console.log('\n🐧 MoonPenguinPoster is running.');
console.log('   Posting daily: 9am, 1pm, 5pm ET\n');

// Startup diagnostics (no posting): confirms the trending-audio API works,
// warms the trending-hashtag cache, and runs the stock sync once immediately
// (rather than waiting for the next :30) so problems -- and a stale stock feed --
// show up in the deploy logs right away instead of at the next scheduled run.
(async () => {
  try { await checkTrendingAudio(); } catch (e) { console.warn('Audio check error:', e.message); }
  try { await getTrendingTags(); } catch (e) { console.warn('⚠️  Trending hashtag refresh failed:', e.message); }
  try { await runStockSync(); } catch (e) { console.warn('⚠️  Stock sync failed at startup:', e.message); }
})();

// RUN_NOW triggers one immediate post. It fires once per value, so leaving
// it set doesn't repost on every restart: to run again, change the value
// (RUN_NOW=2, RUN_NOW=3, ...).
if (process.env.RUN_NOW && process.env.RUN_NOW !== 'false') {
  const { readState, writeState } = require('./state');
  if (readState('run_now_seen', null) === process.env.RUN_NOW) {
    console.log(`⏭️  RUN_NOW=${process.env.RUN_NOW} already ran; change its value to post again`);
  } else {
    writeState('run_now_seen', process.env.RUN_NOW);
    console.log(`🚀 RUN_NOW=${process.env.RUN_NOW} detected, running pipeline immediately...`);
    runPipeline();
  }
}

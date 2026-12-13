// src/tiktok.js
// Sends each reel to your TikTok inbox as a draft (Content Posting API,
// "upload" mode, scope video.upload). TikTok then notifies you in the app;
// you add the caption and post. This mode works before TikTok's full app
// audit, which is only needed for posting publicly with no tap from you.
//
// Setup: scripts/tiktok-auth.js signs in once and prints TIKTOK_REFRESH_TOKEN.
// Railway needs TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REFRESH_TOKEN.
// Access tokens last 24 hours and refresh tokens a year; each use refreshes
// as needed and saves the result to data/tiktok_token.json on the volume.
// Changing TIKTOK_REFRESH_TOKEN in Railway (re-running the script) replaces it.

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const API = 'https://open.tiktokapis.com/v2';
const TOKEN_FILE = path.join(__dirname, '..', 'data', 'tiktok_token.json');

function tiktokEnabled() {
  const { TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REFRESH_TOKEN } = process.env;
  return Boolean(TIKTOK_CLIENT_KEY && TIKTOK_CLIENT_SECRET && (TIKTOK_REFRESH_TOKEN || fs.existsSync(TOKEN_FILE)));
}

function loadTokens() {
  const env = process.env.TIKTOK_REFRESH_TOKEN || null;
  const seed = { access_token: null, refresh_token: env, expires_at: 0, seed_refresh: env };
  if (!fs.existsSync(TOKEN_FILE)) return seed;
  const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (env && saved.seed_refresh !== env) {
    console.log('🔑 New TIKTOK_REFRESH_TOKEN detected, replacing saved TikTok sign-in');
    return seed;
  }
  return saved;
}

function saveTokens(t) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
}

async function getAccessToken() {
  const t = loadTokens();
  if (t.access_token && Date.now() < t.expires_at - 10 * 60 * 1000) return t.access_token;
  if (!t.refresh_token) throw new Error('no TIKTOK_REFRESH_TOKEN set');
  let res;
  try {
    res = await axios.post(`${API}/oauth/token/`, new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: t.refresh_token,
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20000 });
  } catch (e) {
    const d = e.response?.data || {};
    throw new Error(`TikTok sign-in refresh failed (${d.error_description || d.error || e.message})`);
  }
  if (!res.data.access_token) {
    throw new Error(`TikTok sign-in refresh failed (${res.data.error_description || res.data.error || JSON.stringify(res.data)}) -- run scripts/tiktok-auth.js again and update TIKTOK_REFRESH_TOKEN in Railway`);
  }
  saveTokens({
    access_token: res.data.access_token,
    refresh_token: res.data.refresh_token || t.refresh_token,
    expires_at: Date.now() + res.data.expires_in * 1000,
    seed_refresh: t.seed_refresh,
  });
  return res.data.access_token;
}

function apiError(err) {
  const e = err.response?.data?.error;
  return e ? `${e.code}: ${e.message}` : err.message;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Upload the file in one piece (TikTok allows a single chunk up to 64 MB;
// reels here are a few MB) and wait until it lands in the inbox.
async function sendToTikTokInbox(videoPath) {
  try {
    const token = await getAccessToken();
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' };
    const size = fs.statSync(videoPath).size;

    // Name the signed-in account in the logs, so a draft that seems to go
    // missing can be traced to the account it actually went to.
    try {
      const me = await axios.get(`${API}/user/info/?fields=display_name`, { headers: auth, timeout: 10000 });
      const name = me.data?.data?.user?.display_name;
      if (name) console.log(`🎵 TikTok account: ${name}`);
    } catch (e) {
      console.warn(`⚠️  Couldn't look up the TikTok account name (${apiError(e)})`);
    }

    console.log('🎵 Sending reel to the TikTok inbox...');
    const init = await axios.post(`${API}/post/publish/inbox/video/init/`, {
      source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: size, total_chunk_count: 1 },
    }, { headers: auth, timeout: 20000 });
    const { publish_id: publishId, upload_url: uploadUrl } = init.data.data;

    await axios.put(uploadUrl, fs.readFileSync(videoPath), {
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Content-Range': `bytes 0-${size - 1}/${size}` },
      maxBodyLength: Infinity, maxContentLength: Infinity, timeout: 120000,
    });

    for (let i = 0; i < 24; i++) {
      await sleep(5000);
      const st = await axios.post(`${API}/post/publish/status/fetch/`, { publish_id: publishId }, { headers: auth, timeout: 20000 });
      const { status, fail_reason: reason } = st.data.data || {};
      if (status === 'SEND_TO_USER_INBOX' || status === 'PUBLISH_COMPLETE') {
        console.log(`✅ Reel is in the TikTok inbox (TikTok status ${status}, publish id ${publishId})`);
        return publishId;
      }
      if (status === 'FAILED') throw new Error(`TikTok processing failed: ${reason || 'no reason given'}`);
    }
    throw new Error('TikTok was still processing after 2 minutes');
  } catch (err) {
    throw new Error(`TikTok inbox upload failed: ${apiError(err)}`);
  }
}

module.exports = { sendToTikTokInbox, tiktokEnabled };

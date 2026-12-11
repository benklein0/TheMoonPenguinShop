// src/youtube.js
// Uploads each reel to YouTube as a Short (YouTube Data API v3, videos.insert,
// scope youtube.upload). A vertical video under 3 minutes is a Short
// automatically; "#Shorts" in the description helps YouTube file it there.
//
// Setup: scripts/youtube-auth.js signs in once and prints YOUTUBE_REFRESH_TOKEN.
// Railway needs YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN.
// Optional: YOUTUBE_PRIVACY = public (default), unlisted or private.
// POST_TO_YOUTUBE=false turns it off without removing the keys.
//
// Google keeps videos uploaded by an unaudited API project private, whatever
// privacy is asked for, until the project passes YouTube's API audit
// (https://support.google.com/youtube/contact/yt_api_form). Until then, each
// Short lands as private in YouTube Studio for you to switch to Public.

const axios = require('axios');
const fs = require('fs');
const { siteUrl } = require('./links');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

function youtubeEnabled() {
  const { YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN, POST_TO_YOUTUBE } = process.env;
  return POST_TO_YOUTUBE !== 'false' && Boolean(YOUTUBE_CLIENT_ID && YOUTUBE_CLIENT_SECRET && YOUTUBE_REFRESH_TOKEN);
}

function googleError(err) {
  const d = err.response?.data;
  if (!d) return err.message;
  if (d.error_description) return `${d.error}: ${d.error_description}`;
  const e = d.error;
  if (e && typeof e === 'object') {
    const reason = e.errors?.[0]?.reason;
    return `${e.code}${reason ? ` ${reason}` : ''}: ${e.message}`;
  }
  return JSON.stringify(d);
}

// Google refresh tokens don't rotate, so the one from Railway is used as is.
async function getAccessToken() {
  try {
    const res = await axios.post(TOKEN_URL, new URLSearchParams({
      client_id: process.env.YOUTUBE_CLIENT_ID,
      client_secret: process.env.YOUTUBE_CLIENT_SECRET,
      refresh_token: process.env.YOUTUBE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20000 });
    return res.data.access_token;
  } catch (err) {
    const msg = googleError(err);
    const hint = /invalid_grant/.test(msg)
      ? ' -- the sign-in expired or was revoked: run scripts/youtube-auth.js again and update YOUTUBE_REFRESH_TOKEN in Railway (if this keeps happening weekly, publish the OAuth consent screen: Testing mode tokens last 7 days)'
      : '';
    throw new Error(`YouTube sign-in failed (${msg})${hint}`);
  }
}

function youtubeTitle(title) {
  const t = title.replace(/\s+/g, ' ').trim();
  return t.length > 100 ? `${t.slice(0, 97).trim()}...` : t;
}

function youtubeDescription(caption) {
  const text = caption
    .replace(/link in (our |the )?bio/gi, 'link below')
    .replace(/[<>]/g, '')
    .trim();
  const tail = `\n\n🛒 ${siteUrl('youtube')}\n\n#Shorts`;
  return text.slice(0, 5000 - tail.length) + tail;
}

async function postYouTubeShort(videoPath, { title, caption }) {
  console.log('▶️  Uploading Short to YouTube...');
  const token = await getAccessToken();
  const size = fs.statSync(videoPath).size;
  const privacyStatus = ['public', 'unlisted', 'private'].includes(process.env.YOUTUBE_PRIVACY)
    ? process.env.YOUTUBE_PRIVACY
    : 'public';

  try {
    // Resumable upload: ask for an upload URL with the metadata, then send
    // the file in one PUT (reels are a few MB).
    const start = await axios.post(UPLOAD_URL, {
      snippet: {
        title: youtubeTitle(title),
        description: youtubeDescription(caption),
        categoryId: '26', // Howto & Style
      },
      status: {
        privacyStatus,
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: false,
      },
    }, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/mp4',
        'X-Upload-Content-Length': String(size),
      },
      timeout: 30000,
    });
    const uploadUrl = start.headers.location;
    if (!uploadUrl) throw new Error('YouTube gave no upload URL');

    const res = await axios.put(uploadUrl, fs.createReadStream(videoPath), {
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 5 * 60 * 1000,
    });
    const v = res.data;
    const actual = v.status?.privacyStatus;
    console.log(`✅ YouTube Short uploaded! https://youtube.com/shorts/${v.id} (${actual || privacyStatus})`);
    if (actual && actual !== privacyStatus) {
      console.log(`   ℹ️  YouTube set it to ${actual}: unaudited API projects can only upload private videos. Switch it to Public in YouTube Studio, or get the project audited.`);
    }
    return v.id;
  } catch (err) {
    const msg = googleError(err);
    let hint = '';
    if (/quotaExceeded/.test(msg)) hint = ' -- the daily API quota is used up; it resets at midnight Pacific';
    else if (/uploadLimitExceeded/.test(msg)) hint = ' -- the channel hit its daily upload limit';
    else if (/youtubeSignupRequired|youtubeSignup/.test(msg)) hint = ' -- the Google account you signed in with has no YouTube channel';
    else if (/insufficientPermissions|forbidden/i.test(msg)) hint = ' -- sign in again with scripts/youtube-auth.js and tick the YouTube permission';
    throw new Error(`YouTube upload failed (${msg})${hint}`);
  }
}

module.exports = { postYouTubeShort, youtubeEnabled, youtubeDescription, youtubeTitle };

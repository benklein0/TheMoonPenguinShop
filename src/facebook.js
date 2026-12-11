// src/facebook.js
// Posts the same Reel to the Facebook Page, via the Page Reels API:
//   1. start an upload session  (POST /{page-id}/video_reels upload_phase=start)
//   2. hand Facebook the public video URL (rupload.facebook.com, file_url header)
//   3. publish                  (POST /{page-id}/video_reels upload_phase=finish)
//
// Needs FB_PAGE_ID and a token that can post to the Page (pages_manage_posts,
// pages_read_engagement, pages_show_list):
//   FB_PAGE_POST_TOKEN    -- the Page's own token, from
//                            scripts/facebook-page-token.js (preferred), or
//   FB_PAGE_ACCESS_TOKEN  -- the token the trending-audio lookup uses; the
//                            Page token is looked up from it.
// Set POST_TO_FACEBOOK=false to turn it off.

const axios = require('axios');
const { siteUrl } = require('./links');

const API_VERSION = 'v25.0';
const GRAPH = `https://graph.facebook.com/${API_VERSION}`;
const RUPLOAD = `https://rupload.facebook.com/video-upload/${API_VERSION}`;

function facebookEnabled() {
  return process.env.POST_TO_FACEBOOK !== 'false' && Boolean(process.env.FB_PAGE_ID && postToken());
}

function postToken() {
  return process.env.FB_PAGE_POST_TOKEN || process.env.FB_PAGE_ACCESS_TOKEN;
}

// Facebook descriptions can hold a real clickable link, so point the
// Instagram-only "link in bio" wording at a link added at the end.
function facebookCaption(caption) {
  const text = caption.replace(/link in (our |the )?bio/gi, 'link below').trim();
  return `${text}\n\n🛒 ${siteUrl('facebook')}`;
}

function fbError(err) {
  const e = err.response?.data?.error;
  if (!e) return err.message;
  const hint = e.code === 200 || e.code === 10 || /permission/i.test(e.message)
    ? ' -- the Page token needs pages_manage_posts, pages_read_engagement and pages_show_list'
    : e.code === 190 ? ' -- the Facebook token has expired, run scripts/facebook-page-token.js again' : '';
  return `${e.message} (code ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ''})${hint}`;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// The token may be a system-user or user token rather than the
// Page's own token. Reels have to be posted with the Page token, so ask for
// it; if the token already is the Page token (or the lookup fails), use it
// as is.
async function pageToken(pageId, token) {
  try {
    const res = await axios.get(`${GRAPH}/${pageId}`, { params: { fields: 'access_token', access_token: token }, timeout: 15000 });
    if (res.data.access_token) return res.data.access_token;
  } catch (e) {
    console.warn(`⚠️  Could not get the Page's own token (${fbError(e)}), using the token as is`);
  }
  return token;
}

async function postFacebookReel(publicUrl, caption) {
  const pageId = process.env.FB_PAGE_ID;
  try {
    const token = await pageToken(pageId, postToken());
    console.log('📘 Posting Reel to Facebook Page...');
    const start = await axios.post(`${GRAPH}/${pageId}/video_reels`, null, {
      params: { upload_phase: 'start', access_token: token },
    });
    const videoId = start.data.video_id;

    await axios.post(`${RUPLOAD}/${videoId}`, null, {
      headers: { Authorization: `OAuth ${token}`, file_url: publicUrl },
      timeout: 120000,
    });

    // Facebook fetches the file in the background; wait until it has it.
    for (let i = 0; i < 18; i++) {
      const st = await axios.get(`${GRAPH}/${videoId}`, { params: { fields: 'status', access_token: token } });
      const upload = st.data.status?.uploading_phase?.status;
      if (upload === 'complete') break;
      if (upload === 'error') throw new Error(`Facebook could not fetch the video: ${JSON.stringify(st.data.status)}`);
      await sleep(5000);
    }

    const finish = await axios.post(`${GRAPH}/${pageId}/video_reels`, null, {
      params: {
        upload_phase: 'finish',
        video_id: videoId,
        video_state: 'PUBLISHED',
        description: facebookCaption(caption),
        access_token: token,
      },
    });
    if (!finish.data.success) throw new Error(`publish returned ${JSON.stringify(finish.data)}`);
    console.log(`✅ Facebook Reel published! Video ID: ${videoId}`);
    return videoId;
  } catch (err) {
    throw new Error(`Facebook Reel failed: ${fbError(err)}`);
  }
}

module.exports = { postFacebookReel, facebookEnabled, facebookCaption };

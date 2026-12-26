// src/tiktokAutopost.js
// Posts reels to a TikTok account with no tap from you, through Buffer
// (buffer.com). TikTok only lets approved apps post publicly, and doesn't
// approve apps that just post to their owner's account; Buffer is approved.
//
// It posts a second version of the reel that says "link in bio". TikTok Shop
// gives strikes for that, so this is only for when we're not selling there
// (we stopped in December 2026). While it's on, the drafts to the TikTok inbox
// (tiktok.js, tiktokHandoff.js) are off. Buffer can't attach Shop products.
//
// Railway variables:
//   TIKTOK_AUTOPOST=true        on/off switch (off unless "true")
//   BUFFER_API_KEY              Buffer -> Settings -> API
//   BUFFER_TIKTOK_CHANNEL_ID    from `node scripts/buffer-tiktok.js`
//   TIKTOK_AUTOPOST_PER_DAY     default 1

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { readState, writeState } = require('./state');

const API = 'https://api.buffer.com';
const UPLOAD_URL = 'https://uploads.buffer.com/uploads';
const BIO_RE = /\blink in (my |our |the )?bio\b/i;
const VOICE_CTAS = ['The link is in our bio.', 'Find it at the link in our bio.', 'Tap the link in our bio to shop.'];
const SCREEN_CTA = 'Link in bio';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function autopostEnabled() {
  return process.env.TIKTOK_AUTOPOST === 'true' && Boolean(process.env.BUFFER_API_KEY && process.env.BUFFER_TIKTOK_CHANNEL_ID);
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

function autopostDue() {
  if (!autopostEnabled()) return false;
  const perDay = parseInt(process.env.TIKTOK_AUTOPOST_PER_DAY || '1', 10);
  const s = readState('tiktok_autopost', {});
  return (s.day === today() ? s.count : 0) < (Number.isNaN(perDay) ? 1 : perDay);
}

function countAutopost() {
  const s = readState('tiktok_autopost', {});
  writeState('tiktok_autopost', { day: today(), count: (s.day === today() ? s.count : 0) + 1 });
}

// The voiceover ends with a "now in the shop" sentence; swap that for the bio one.
function bioScript(script) {
  const sentences = String(script).trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const body = sentences.length > 1 ? sentences.slice(0, -1) : sentences;
  return [...body, VOICE_CTAS[Math.floor(Math.random() * VOICE_CTAS.length)]].join(' ');
}

// The Instagram caption already points at the link in bio; drop its website line.
function autopostCaption(caption) {
  const text = String(caption).split('\n').filter(l => !/^\s*🛍️/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (/\bbio\b/i.test(text)) return text.slice(0, 2200);
  const at = text.search(/\n+#/);
  return (at < 0 ? `${text} Link in bio.` : `${text.slice(0, at)} Link in bio.${text.slice(at)}`).slice(0, 2200);
}

const headers = () => ({ Authorization: `Bearer ${process.env.BUFFER_API_KEY}` });

function errorText(err) {
  const d = err.response?.data;
  return d?.errors?.[0]?.message || d?.error || d?.message || err.message;
}

async function gql(query, variables = {}) {
  const res = await axios.post(API, { query, variables }, { headers: headers(), timeout: 30000 });
  if (res.data.errors?.length) throw new Error(res.data.errors[0].message);
  return res.data.data;
}

async function listChannels() {
  const { account } = await gql('query { account { organizations { id name } } }');
  const out = [];
  for (const org of account.organizations) {
    const { channels } = await gql(
      'query($id: OrganizationId!) { channels(input: { organizationId: $id }) { id name displayName service } }', { id: org.id });
    out.push(...channels.map(c => ({ ...c, organizationId: org.id })));
  }
  return out;
}

async function uploadVideo(videoPath, organizationId) {
  const b64 = s => Buffer.from(s).toString('base64');
  const size = fs.statSync(videoPath).size;
  const res = await axios.post(UPLOAD_URL, fs.readFileSync(videoPath), {
    headers: {
      ...headers(),
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Length': size,
      'Upload-Metadata': `filename ${b64(path.basename(videoPath))},organizationId ${b64(organizationId)}`,
    },
    maxBodyLength: Infinity, maxContentLength: Infinity, timeout: 180000,
  });
  let asset = res.data;
  for (let i = 0; i < 24 && asset.status === 'processing'; i++) {
    await sleep(5000);
    const { assets } = await gql(
      'query($org: OrganizationId!, $ids: [AssetId!]!) { assets(input: { organizationId: $org, ids: $ids }) { edges { node { id status } } } }',
      { org: organizationId, ids: [asset.id] });
    asset = assets.edges[0]?.node || asset;
  }
  if (asset.status !== 'ready') throw new Error(`Buffer couldn't prepare the video (${asset.status})`);
  return asset.id;
}

const CREATE = `mutation($input: CreatePostInput!) {
  createPost(input: $input) {
    ... on PostActionSuccess { post { id status } }
    ... on MutationError { message }
  }
}`;

// draft: true leaves it in Buffer as a draft, for testing: nothing is posted.
async function postToTikTok(videoPath, { caption, aiVoice = false, draft = false, onCreated = null }) {
  try {
    const channel = (await listChannels()).find(c => c.id === process.env.BUFFER_TIKTOK_CHANNEL_ID);
    if (!channel) throw new Error('BUFFER_TIKTOK_CHANNEL_ID is not one of your Buffer channels');
    if (channel.service !== 'tiktok') throw new Error(`that Buffer channel is ${channel.service}, not TikTok`);
    console.log(`🎵 ${draft ? 'Saving a Buffer draft' : 'Auto-posting to TikTok'} for ${channel.displayName || channel.name}...`);

    const assetId = await uploadVideo(videoPath, channel.organizationId);
    const { createPost } = await gql(CREATE, {
      input: {
        channelId: channel.id,
        text: caption,
        schedulingType: 'automatic',
        mode: draft ? 'addToQueue' : 'shareNow',
        ...(draft ? { saveToDraft: true } : {}),
        assets: [{ video: { id: assetId } }],
        // TikTok requires both labels: it promotes our own business, and the
        // narrator's voice is AI-made.
        metadata: { tiktok: { isBrandOrganic: true, isBrandedContent: false, isAiGenerated: aiVoice } },
      },
    });
    if (!createPost.post) throw new Error(createPost.message || 'Buffer refused the post');
    if (onCreated) onCreated();
    const { id } = createPost.post;
    if (draft) return { id, status: 'draft' };

    for (let i = 0; i < 24; i++) {
      await sleep(5000);
      const { post } = await gql('query($id: PostId!) { post(input: { id: $id }) { status externalLink error { message } } }', { id });
      if (post.status === 'sent') {
        console.log(`✅ Posted to TikTok${post.externalLink ? `: ${post.externalLink}` : ''}`);
        return { id, status: 'sent' };
      }
      if (post.status === 'error') throw new Error(post.error?.message || 'TikTok refused the post');
    }
    console.log('⏳ Buffer has the TikTok post but is still sending it; check Buffer if it does not show up');
    return { id, status: 'sending' };
  } catch (err) {
    throw new Error(`TikTok auto-post failed: ${errorText(err)}`);
  }
}

module.exports = { autopostEnabled, autopostDue, countAutopost, bioScript, autopostCaption, listChannels, postToTikTok, BIO_RE, SCREEN_CTA };

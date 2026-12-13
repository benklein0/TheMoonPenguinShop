// src/tiktokHandoff.js
// Hands each reel to you for TikTok. After every post you get an email with
// the TikTok caption and either:
//   - "it's in your TikTok inbox" (when the TikTok drafts upload worked), or
//   - a link to the video: open it on your phone, Share -> Save Video, then
//     TikTok -> + -> pick it -> paste the caption.
//
// The linked video stays on Cloudinary for HANDOFF_DAYS, then is deleted.
//
// Email goes through Resend (resend.com, free tier): set RESEND_API_KEY and
// NOTIFY_EMAIL (and RESEND_FROM_EMAIL once you've verified a domain there).
// With NTFY_TOPIC set (see phoneNotify.js) it comes as a phone notification
// instead, with the product to tag and its Etsy link; email is then only the
// fallback if the notification fails. Without either, it's only in the logs.
// TIKTOK_HANDOFF=false turns this off.

const axios = require('axios');
const { readState, writeState } = require('./state');
const { deleteFromCloudinary } = require('./instagram');
const { phoneNotifyEnabled, sendPhoneNotification } = require('./phoneNotify');
const { makeTikTokCaption } = require('./tiktokCaption');
const { matchTikTokProduct } = require('./tiktokShop');

const HANDOFF_DAYS = 14;

function handoffEnabled() {
  return process.env.TIKTOK_HANDOFF !== 'false';
}

// Same caption as Instagram, kept under TikTok's 2,200-character limit.
function tiktokCaption(caption) {
  return caption.trim().slice(0, 2200);
}

const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Remember a Cloudinary upload we're keeping for you, and delete the ones
// older than HANDOFF_DAYS.
async function keepForHandoff(publicId) {
  const kept = readState('tiktok_handoff', []);
  const cutoff = Date.now() - HANDOFF_DAYS * 24 * 60 * 60 * 1000;
  const stale = kept.filter(k => k.at < cutoff);
  for (const k of stale) await deleteFromCloudinary(k.publicId);
  writeState('tiktok_handoff', [...kept.filter(k => k.at >= cutoff), { publicId, at: Date.now() }]);
}

// Which TikTok Shop product to link, in words for the notification/email.
function productLine(title, match) {
  if (!match) return { line: `🛍️ Not in TikTok Shop yet: ${title}`, hasProduct: false };
  if (match.exact) return { line: `🛍️ Link this TikTok product: ${match.product.title}`, hasProduct: true };
  return {
    line: `🛍️ Closest TikTok product: ${match.product.title}\n(Not the same piece: ${title} isn't in TikTok Shop yet.)`,
    hasProduct: true,
  };
}

// Two notifications: what to do and which product to link, then the caption
// on its own so a long-press copies just the caption.
async function notifyPhone({ title, videoUrl, listingUrl, text, product, inInbox }) {
  const how = inInbox
    ? 'In TikTok: Inbox → System notifications → "Your video from … is ready". Post, link the product, paste the caption (next notification).'
    : `Save the video to your phone first: ${videoUrl}`;
  const message = [
    how,
    '',
    product.line,
    ...(listingUrl ? ['', `Etsy listing: ${listingUrl}`] : []),
  ].join('\n');
  const actions = [];
  if (!inInbox) actions.push({ action: 'view', label: 'Open video', url: videoUrl });
  if (listingUrl) actions.push({ action: 'view', label: 'Open on Etsy', url: listingUrl });
  await sendPhoneNotification({
    title: `🎵 TikTok draft ready: ${title}`.slice(0, 200),
    message,
    clickUrl: inInbox ? undefined : videoUrl,
    actions,
  });
  await sendPhoneNotification({ title: '📝 TikTok caption (long-press to copy)', message: text });
}

async function sendHandoff({ title, videoUrl, listingUrl, caption, inInbox }) {
  const listingId = (String(listingUrl || '').match(/\/listing\/(\d+)/) || [])[1] || null;
  const match = matchTikTokProduct({ title, listingId });
  const product = productLine(title, match);
  console.log(`🛍️  TikTok Shop: ${match ? `${match.exact ? 'link' : 'closest'} "${match.product.title}"` : 'no matching product'}`);
  const text = tiktokCaption(await makeTikTokCaption(caption, { title, hasProduct: product.hasProduct }));
  console.log(`🎵 TikTok handoff${inInbox ? ' (video is in the TikTok inbox)' : `: ${videoUrl}`}`);

  if (phoneNotifyEnabled()) {
    try {
      await notifyPhone({ title, videoUrl, listingUrl, text, product, inInbox });
      console.log('📱 TikTok handoff sent to your phone');
      return;
    } catch (err) {
      console.warn(`⚠️  ${err.message} (sending the email instead)`);
    }
  }

  const { RESEND_API_KEY, NOTIFY_EMAIL } = process.env;
  if (!RESEND_API_KEY || !NOTIFY_EMAIL) {
    console.log('   (set RESEND_API_KEY and NOTIFY_EMAIL to get this by email)');
    return;
  }

  const steps = inInbox
    ? `<ol>
         <li>Open TikTok and tap the notification (or Inbox) for the new draft.</li>
         <li>Post, link the product below, and paste the caption.</li>
       </ol>`
    : `<p><a href="${esc(videoUrl)}" style="font-size:18px;font-weight:bold">▶︎ Open the video</a></p>
       <ol>
         <li>On your phone, open the link above, tap <b>Share</b> → <b>Save Video</b>.</li>
         <li>Open TikTok → <b>+</b> → pick the newest video.</li>
         <li>Paste the caption below and post.</li>
       </ol>
       <p style="color:#888;font-size:12px">The link works for ${HANDOFF_DAYS} days.</p>`;

  try {
    await axios.post('https://api.resend.com/emails', {
      from: process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev',
      to: NOTIFY_EMAIL,
      subject: `🎵 Ready for TikTok: ${title}`,
      html: `<p>Today's reel is ready for TikTok${inInbox ? ' and waiting in your TikTok inbox' : ''}.</p>
        ${steps}
        <p><b>${esc(product.line).replace(/\n/g, '<br>')}</b>${listingUrl ? ` (<a href="${esc(listingUrl)}">Etsy listing</a>)` : ''}</p>
        <p><b>Caption</b> (press and hold to copy):</p>
        <pre style="white-space:pre-wrap;font-family:inherit;background:#f5f0e8;padding:12px">${esc(text)}</pre>`,
    }, { headers: { Authorization: `Bearer ${RESEND_API_KEY}` }, timeout: 20000 });
    console.log('📧 TikTok handoff email sent');
  } catch (err) {
    console.warn('⚠️  TikTok handoff email failed (non-fatal):', err.response?.data?.message || err.message);
  }
}

module.exports = { handoffEnabled, keepForHandoff, sendHandoff, tiktokCaption };

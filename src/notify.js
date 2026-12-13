// src/notify.js
// After each successful post, email a quick reminder with the direct link --
// Instagram's Graph API still cannot attach a clickable link sticker to a
// Story automatically (confirmed against Meta's own docs), so this closes
// the gap: open Instagram, tap today's story, paste the link, add the
// sticker. About 10 seconds instead of hunting for the URL.
//
// Entirely optional -- silently does nothing if Resend isn't configured,
// the same non-fatal fallback pattern as trending audio in instagram.js.
const axios = require('axios');

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
const NOTIFY_EMAIL = process.env.NOTIFY_EMAIL;

async function sendPostNotification({ title, productUrl, caption }) {
  if (!RESEND_API_KEY || !NOTIFY_EMAIL) return;

  try {
    const html = `
      <p>Just posted${title ? `: <strong>${title}</strong>` : ''}.</p>
      ${productUrl ? `<p>Product link: <a href="${productUrl}">${productUrl}</a></p>` : ''}
      <p>📱 Reminder: Instagram's API still can't add a clickable link sticker to the Story automatically. Open Instagram → tap today's story → add a link sticker → paste the link above.</p>
      <hr>
      <pre style="color:#888;font-size:12px;white-space:pre-wrap;font-family:inherit;">${caption || ''}</pre>
    `;

    await axios.post('https://api.resend.com/emails', {
      from: RESEND_FROM_EMAIL,
      to: NOTIFY_EMAIL,
      subject: `🐧 New post live${title ? `: ${title}` : ''} — add your Story link sticker`,
      html,
    }, {
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' }
    });
    console.log('📧 Post notification email sent');
  } catch (err) {
    console.warn('⚠️  Could not send post notification email (non-fatal):', err.response?.data?.message || err.message);
  }
}

module.exports = { sendPostNotification };

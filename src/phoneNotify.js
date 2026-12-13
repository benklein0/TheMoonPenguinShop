// src/phoneNotify.js
// Push notifications to your phone through ntfy (ntfy.sh, free, no account).
//
// Setup: install the ntfy app on your phone, tap + and subscribe to a topic
// name nobody could guess (anyone who knows the name can read it), e.g.
// moonpenguin-tiktok-7f3k9q. Then set NTFY_TOPIC to that name in Railway.
// Optional: NTFY_SERVER (default https://ntfy.sh) and NTFY_TOKEN, for a
// self-hosted or password-protected server.

const axios = require('axios');

// ntfy turns messages over 4096 bytes into file attachments; stay under that.
const MAX_BYTES = 3800;

function phoneNotifyEnabled() {
  return Boolean(process.env.NTFY_TOPIC);
}

function fitBytes(text, max = MAX_BYTES) {
  if (Buffer.byteLength(text) <= max) return text;
  let out = text;
  while (Buffer.byteLength(out + '…') > max) out = out.slice(0, -50);
  return out + '…';
}

// Throws on failure so the caller can fall back to email.
async function sendPhoneNotification({ title, message, clickUrl, actions = [] }) {
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.NTFY_TOKEN) headers.Authorization = `Bearer ${process.env.NTFY_TOKEN}`;
  try {
    await axios.post(server, {
      topic: process.env.NTFY_TOPIC,
      title,
      message: fitBytes(message),
      ...(clickUrl ? { click: clickUrl } : {}),
      ...(actions.length ? { actions } : {}),
    }, { headers, timeout: 15000 });
  } catch (err) {
    const d = err.response?.data;
    throw new Error(`ntfy notification failed (${d?.error || err.message})`);
  }
}

module.exports = { phoneNotifyEnabled, sendPhoneNotification };

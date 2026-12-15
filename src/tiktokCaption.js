// src/tiktokCaption.js
// A TikTok version of the Instagram caption: shorter, with the words people
// search on TikTok (what it is, who it's for), and a call to action that
// points at the product link on the video instead of "link in bio".
// Nothing may point off TikTok (our website, Etsy, "link in bio" or the
// profile link): TikTok Shop removes the video's products and takes points
// off for it. Every caption goes through stripOffTikTok() as a last check.
// Falls back to a plain rewrite of the Instagram caption if Claude fails.

const Anthropic = require('@anthropic-ai/sdk');
const { textFromMessage } = require('./state');
const { stripOffPlatform } = require('./voiceover');

const MODEL = process.env.TIKTOK_CAPTION_MODEL || 'claude-sonnet-5-5';
const MAX_TAGS = 5;

// Like the video rule, but "product link" is fine here: it's TikTok's own.
const OFF_TIKTOK_RE = /\b(bio|website|web site|etsy|dot com|www|profile)\b|\.com\b|https?:\/\/|link in (our |the )?(bio|profile)/i;
const ctaFor = hasProduct => (hasProduct ? 'Tap the product link to shop.' : 'Find more handmade pieces in our TikTok Shop.');

function stripOffTikTok(text, hasProduct) {
  return stripOffPlatform(text, ctaFor(hasProduct), OFF_TIKTOK_RE);
}

// Splits the Instagram caption (text, "🛍️ domain" line, hashtags) apart.
function parseCaption(caption) {
  const tags = caption.match(/#[A-Za-z0-9_]+/g) || [];
  const text = caption
    .split('\n')
    .filter(l => !/^\s*🛍️/.test(l) && !/^\s*(#[A-Za-z0-9_]+\s*)+$/.test(l))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return { text, tags: [...new Set(tags)] };
}

function tiktokTags(tags, hasProduct) {
  const out = ['#themoonpenguinshop'];
  for (const t of tags) if (out.length < MAX_TAGS - 1 && !out.includes(t.toLowerCase())) out.push(t.toLowerCase());
  out.push(hasProduct ? '#tiktokshop' : '#handmade');
  return [...new Set(out)];
}

function fallbackText(text, hasProduct) {
  // Swap the sentence that points at the bio link (or anywhere off TikTok) for the TikTok one.
  const kept = stripOffPlatform(text, '', OFF_TIKTOK_RE);
  return `${kept} ${ctaFor(hasProduct)}`.trim();
}

async function makeTikTokCaption(caption, { title, hasProduct = false } = {}) {
  const { text, tags } = parseCaption(caption);
  let body = null;
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
      const msg = await client.messages.create({
        model: MODEL,
        max_tokens: 2000,
        messages: [{
          role: 'user',
          content: `Rewrite this Instagram caption for TikTok, for TheMoonPenguinShop (handmade brass-and-resin accessories).

Product: ${title || ''}
Instagram caption: ${text}

Rules:
- One or two short sentences, under 150 characters total.
- Use the plain words a shopper would search on TikTok (what the item is, e.g. "pill case", "compact mirror", "bag charm", and who it's a gift for).
- Keep it clear the piece is handmade.
- End with: "${ctaFor(hasProduct)}"
- Never mention a website, a URL, Etsy, our bio or profile, or "link in bio". TikTok Shop penalizes anything that sends shoppers off TikTok.
- No hashtags, at most one emoji.

Return ONLY the caption.`,
        }],
      });
      body = textFromMessage(msg).replace(/(^|\s)#[A-Za-z0-9_]+/g, '').replace(/^["“]|["”]$/g, '').trim() || null;
    } catch (err) {
      console.warn(`⚠️  TikTok caption rewrite failed, using the Instagram text (${err.message})`);
    }
  }
  if (!body) body = fallbackText(text, hasProduct);
  body = stripOffTikTok(body, hasProduct);
  return `${body}\n\n${tiktokTags(tags, hasProduct).join(' ')}`.slice(0, 2200);
}

module.exports = { makeTikTokCaption, parseCaption, tiktokTags, stripOffTikTok };

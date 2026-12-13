// src/tiktokCaption.js
// A TikTok version of the Instagram caption: shorter, with the words people
// search on TikTok (what it is, who it's for), and a call to action that
// points at the product link on the video instead of "link in bio".
// Falls back to a plain rewrite of the Instagram caption if Claude fails.

const Anthropic = require('@anthropic-ai/sdk');
const { textFromMessage } = require('./state');

const MODEL = process.env.TIKTOK_CAPTION_MODEL || 'claude-sonnet-5-5';
const MAX_TAGS = 5;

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
  const cta = hasProduct ? 'Tap the product link to shop.' : 'Shop from the link in our profile.';
  // Swap the sentence that points at the bio link for the TikTok one.
  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const kept = sentences.filter(s => !/link in (our )?bio|in (our|the) bio/i.test(s));
  return `${kept.join('').trim()} ${cta}`.trim();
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
- End with: ${hasProduct ? '"Tap the product link to shop."' : 'a short nudge to shop from our profile.'}
- No hashtags, no URLs, at most one emoji.

Return ONLY the caption.`,
        }],
      });
      body = textFromMessage(msg).replace(/(^|\s)#[A-Za-z0-9_]+/g, '').replace(/^["“]|["”]$/g, '').trim() || null;
    } catch (err) {
      console.warn(`⚠️  TikTok caption rewrite failed, using the Instagram text (${err.message})`);
    }
  }
  if (!body) body = fallbackText(text, hasProduct);
  return `${body}\n\n${tiktokTags(tags, hasProduct).join(' ')}`.slice(0, 2200);
}

module.exports = { makeTikTokCaption, parseCaption, tiktokTags };

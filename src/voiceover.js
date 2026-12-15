// src/voiceover.js
// Writes a voiceover script with Claude (varied angle + tone every time, with
// a banned-phrase filter and a memory of recent openings), then voices it
// with ElevenLabs.

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { readState, pushRecent, pickFresh, textFromMessage } = require('./state');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'gsm4lUH9bnZ3pjR1Pw7w'; // Claire
const OUTPUT_DIR = './tmp';

// Words that send people off the platform the video is on. Videos and
// voiceovers must not say them (the same video goes to TikTok, where that's a
// TikTok Shop violation); each platform's caption says where to buy.
const OFF_PLATFORM_PHRASES = ['link in bio', 'link in our bio', 'in our bio', 'in the bio', 'bio', 'link',
  'website', 'web site', 'etsy', 'dot com', '.com', 'www'];
const OFF_PLATFORM_RE = /\b(link|bio|website|web site|etsy|dot com|www)\b|\.com\b|https?:\/\//i;

// Drops each sentence that matches `re` (default: anything pointing off the
// platform); adds `cta` if anything was dropped.
function stripOffPlatform(text, cta = '', re = OFF_PLATFORM_RE) {
  const sentences = String(text).trim().split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const kept = sentences.filter(s => !re.test(s));
  if (kept.length === sentences.length) return String(text).trim();
  return [...kept, cta].filter(Boolean).join(' ').trim();
}

// Phrases the scripts kept leaning on, plus the off-platform ones. Checked
// case-insensitively after generation; a script that uses any is regenerated.
const BANNED_PHRASES = [
  'oh my gosh', 'oh my god', 'omg', 'oh my goodness', 'oh wow',
  'you need to see', 'you have to see', 'i just found', 'i found this',
  'look at this', 'obsessed', 'literally', 'you guys', 'okay so',
  'ok so', 'stop scrolling', 'can we talk about', 'hear me out',
  ...OFF_PLATFORM_PHRASES,
];

// Each script gets one angle (what the script is about) ...
const ANGLES = [
  { id: 'gift', text: 'Frame it as a gift idea: who in your life this is perfect for, and why it beats a generic gift.' },
  { id: 'maker', text: 'Focus on how it is made: small-batch, by hand, brass figure set into resin, no two exactly alike.' },
  { id: 'everyday', text: 'Paint a quick everyday moment where this piece gets used (in a bag, on a desk, at the table), then name what it is.' },
  { id: 'detail', text: 'Zoom in on one or two specific visual details (the color of the resin, the little brass figure, the finish) like a slow close-up.' },
  { id: 'question', text: 'Open with a short, genuine question to the viewer that the product answers. Not clickbait.' },
  { id: 'review', text: 'Build it around what a real customer said (provided below). Quote or paraphrase briefly and attribute it to "a customer".' },
  { id: 'three', text: 'Give three quick reasons to love it, in a natural spoken rhythm (not "number one, number two").' },
  { id: 'story', text: 'Tell a tiny whimsical story about the animal or charm on the piece, then land on the product.' },
  { id: 'practical', text: 'Be practical and clear: what it is, what it holds or does, size or feel, and why it is handy. Warm but no hype.' },
  { id: 'aesthetic', text: 'Describe the vibe or aesthetic it fits (cottagecore, dark academia, witchy, vintage, maximalist) and the kind of person who would love it.' },
];

// ... and one delivery tone.
const TONES = [
  { id: 'cozy', text: 'calm, cozy and soft, like a quiet recommendation', style: 0.2 },
  { id: 'playful', text: 'playful and lightly witty, with a little charm', style: 0.45 },
  { id: 'dreamy', text: 'dreamy and descriptive, unhurried', style: 0.25 },
  { id: 'confident', text: 'confident and polished, like a boutique owner describing a favorite piece', style: 0.3 },
  { id: 'friendly', text: 'friendly and down-to-earth, plain words, no hype', style: 0.3 },
];

// Neutral on purpose (no link, bio, website or Etsy): the same video goes to
// TikTok too. Each platform's caption says where to buy.
const CTAS = [
  'It is in the shop now.',
  'Available now in our shop.',
  'Shop it now.',
  'Find it in our shop today.',
  'Make it yours, it is in the shop now.',
  'Now in the shop.',
];

function getRandomReview() {
  try {
    const reviews = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'reviews.json'), 'utf8'));
    const fiveStars = reviews.filter(r => r.stars === 5 && r.text.length < 220);
    return fiveStars[Math.floor(Math.random() * fiveStars.length)];
  } catch {
    return null;
  }
}

function findBanned(script) {
  const lower = script.toLowerCase();
  return BANNED_PHRASES.filter(p => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
}

function firstWords(script, n = 6) {
  return script.split(/\s+/).slice(0, n).join(' ');
}

let lastTone = null; // exposed to generateVoiceover so the voice matches

async function generateVoiceoverScript(listing) {
  console.log('📝 Generating voiceover script...');

  const history = readState('voiceover_history', []);
  const recentAngles = history.slice(-4).map(h => h.angle);
  const recentTones = history.slice(-2).map(h => h.tone);
  const recentOpenings = history.slice(-10).map(h => firstWords(h.script));
  const recentCtas = history.slice(-3).map(h => h.cta);

  const review = getRandomReview();
  let angle = pickFresh(ANGLES, recentAngles);
  if (angle.id === 'review' && !review) angle = ANGLES.find(a => a.id === 'detail');
  const tone = pickFresh(TONES, recentTones);
  const cta = pickFresh(CTAS, recentCtas);
  lastTone = tone;
  console.log(`   Angle: ${angle.id} | Tone: ${tone.id}`);

  const prompt = `Write a short voiceover script for a ~15-second Instagram Reel for TheMoonPenguinShop, a small handmade accessories shop (brass figures set in resin: pill boxes, compact mirrors, bag hooks, keychains).

Product: ${listing.title}
${listing.price ? `Price: ${listing.price}` : ''}
${listing.description ? `Description: ${listing.description.substring(0, 600)}` : ''}
${angle.id === 'review' && review ? `Customer review: "${review.text}"` : ''}

Angle for this script: ${angle.text}
Tone: ${tone.text}.

Rules:
- 3-4 sentences, 35-50 words total, written to be spoken aloud.
- Mention that it is handmade, but vary how you say it.
- Include at least one concrete detail about this specific product.
- End with this call to action, or a very close natural variation: "${cta}"
- Do NOT open with an exclamation or filler interjection. Start with a real sentence.
- Never use any of these words or phrases: ${BANNED_PHRASES.map(p => `"${p}"`).join(', ')}.
- Do not pretend to be a customer or say "I found". Speak as the shop, or as a neutral narrator.
- Do not start the way any of these recent scripts started:
${recentOpenings.length ? recentOpenings.map(o => `  - "${o}..."`).join('\n') : '  (none yet)'}
- No emojis, hashtags, stage directions, or quotation marks around the script.

Return ONLY the script text.`;

  let script = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const message = await client.messages.create({
      model: 'claude-opus-4-5',
      max_tokens: 250,
      temperature: 1,
      messages: [{ role: 'user', content: prompt }],
    });
    script = textFromMessage(message).replace(/^["']|["']$/g, '').trim();
    const banned = findBanned(script);
    if (banned.length === 0) break;
    console.warn(`   ⚠️  Script used banned phrase(s) [${banned.join(', ')}], regenerating (${attempt}/3)`);
    if (attempt === 3) {
      // Last resort: strip a leading interjection like "Oh my gosh," rather than fail the post.
      script = script.replace(/^(oh my (gosh|god|goodness)|omg|oh wow|okay so|ok so)[,!.\s]*/i, '');
      script = stripOffPlatform(script, cta);
      script = script.charAt(0).toUpperCase() + script.slice(1);
    }
  }

  pushRecent('voiceover_history', { angle: angle.id, tone: tone.id, cta, script, at: new Date().toISOString() }, 20);
  console.log(`✅ Script: "${script.substring(0, 100)}..."`);
  return script;
}

// ElevenLabs alignment is per character; fold it into words with start/end
// times in seconds.
function wordsFromAlignment(al) {
  if (!al || !Array.isArray(al.characters)) return [];
  const words = [];
  let cur = null;
  al.characters.forEach((ch, i) => {
    const start = al.character_start_times_seconds[i];
    const end = al.character_end_times_seconds[i];
    if (/\s/.test(ch)) { if (cur) { words.push(cur); cur = null; } return; }
    if (!cur) cur = { text: '', start, end };
    cur.text += ch;
    cur.end = end;
  });
  if (cur) words.push(cur);
  return words;
}

// Errors come back as raw bytes or JSON; surface the real reason
// (invalid voice_id, quota_exceeded, ...) in the logs.
function elevenError(err) {
  if (!err.response) return err.message;
  let detail = err.response.data;
  try {
    if (Buffer.isBuffer(detail) || detail instanceof ArrayBuffer) detail = Buffer.from(detail).toString('utf8');
    if (typeof detail === 'string') detail = JSON.parse(detail);
  } catch { /* keep raw text */ }
  const msg = detail?.detail?.message || detail?.detail?.status || (typeof detail === 'string' ? detail : JSON.stringify(detail));
  return `ElevenLabs ${err.response.status}: ${msg}`;
}

// opts (all optional): voiceId, style, stability, speed -- used by the penguin
// studio to give the mascot its own, livelier voice.
async function generateVoiceover(script, opts = {}) {
  console.log('🎙️  Generating voiceover with ElevenLabs...');

  if (!ELEVENLABS_API_KEY) {
    throw new Error('Missing ELEVENLABS_API_KEY env var');
  }

  // Small, tone-matched variation in delivery so every clip doesn't have the
  // exact same cadence. Stays in a safe range for the voice.
  const style = opts.style ?? (lastTone ? lastTone.style : 0.3);
  const stability = opts.stability ?? 0.4 + Math.random() * 0.2; // 0.40-0.60
  const voiceId = opts.voiceId || VOICE_ID;

  const body = {
    text: script,
    model_id: 'eleven_multilingual_v2',
    voice_settings: { stability, similarity_boost: 0.75, style, use_speaker_boost: true, ...(opts.speed ? { speed: opts.speed } : {}) },
  };
  const headers = { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' };

  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const audioPath = path.join(OUTPUT_DIR, 'voiceover.mp3');
  const wordsPath = `${audioPath}.words.json`;
  if (fs.existsSync(wordsPath)) fs.unlinkSync(wordsPath);

  // Preferred: the with-timestamps endpoint, which also says when each
  // character is spoken -- used to sync on-screen captions to the voice.
  try {
    const res = await axios.post(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps`,
      body, { headers, timeout: 45000 }
    );
    fs.writeFileSync(audioPath, Buffer.from(res.data.audio_base64, 'base64'));
    const words = wordsFromAlignment(res.data.alignment || res.data.normalized_alignment);
    if (words.length) fs.writeFileSync(wordsPath, JSON.stringify(words));
    console.log(`✅ Voiceover generated (${words.length} timed words for captions)`);
    return audioPath;
  } catch (err) {
    console.warn(`⚠️  Timed voiceover failed (${elevenError(err)}), retrying without timings`);
  }

  let response;
  try {
    response = await axios.post(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
      body,
      { headers: { ...headers, Accept: 'audio/mpeg' }, responseType: 'arraybuffer', timeout: 30000 }
    );
  } catch (err) {
    throw new Error(elevenError(err));
  }

  fs.writeFileSync(audioPath, Buffer.from(response.data));
  console.log('✅ Voiceover generated');
  return audioPath;
}

module.exports = { generateVoiceoverScript, generateVoiceover, BANNED_PHRASES, findBanned, stripOffPlatform, OFF_PLATFORM_RE };

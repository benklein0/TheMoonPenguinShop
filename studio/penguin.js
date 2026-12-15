// studio/penguin.js
// Makes "Moon Penguin" videos on the Mac: the shop's low-poly penguin mascot
// talks about one product from its night workshop, with the product photo on
// an easel, camera cuts, and word-by-word captions. Finished videos go into
// videos/penguin/<listing_id>.mp4 (+ .json with the listing and script);
// commit and push them and the Railway poster works through the queue
// (see src/penguin.js).
//
//   node studio/penguin.js                 one video for a listing that has none yet
//   node studio/penguin.js --count 3       three videos
//   node studio/penguin.js --listing 1234567890
//   node studio/penguin.js --fast          720p, fewer samples (quick look)
//   node studio/penguin.js --mac-voice     use the Mac's voice if ElevenLabs isn't set up (for tests only)
//   node studio/penguin.js --keep          keep the frames and .blend in tmp/penguin_work
//
// Needs Blender (BLENDER_PATH, default /Applications/Blender.app), ffmpeg,
// ANTHROPIC_API_KEY and ELEVENLABS_API_KEY in .env. A 25-second video takes
// roughly 30 minutes to render.

const path = require('path');
const ROOT = path.join(__dirname, '..');
process.chdir(ROOT);
require('dotenv').config();

const fs = require('fs');
const axios = require('axios');
const sharp = require('sharp');
const { spawn, execFileSync } = require('child_process');
const Anthropic = require('@anthropic-ai/sdk');
const { getActiveListings } = require('../src/rss');
const { listingIdOf } = require('../src/etsyVideos');
const { generateVoiceover, findBanned, BANNED_PHRASES } = require('../src/voiceover');
const { readState, pushRecent, pickFresh, textFromMessage } = require('../src/state');

const BLENDER = process.env.BLENDER_PATH || '/Applications/Blender.app/Contents/MacOS/Blender';
const MODEL = process.env.PENGUIN_MODEL || 'claude-opus-5-5';
// PENGUIN_QUEUE_DIR lets studio/weekly.sh render straight into its clean
// checkout of GitHub's main, which it then commits and pushes.
const QUEUE_DIR = process.env.PENGUIN_QUEUE_DIR || path.join(ROOT, 'videos', 'penguin');
const WORK = path.join(ROOT, 'tmp', 'penguin_work');
const FONT = path.join(ROOT, 'assets', 'fonts', 'Montserrat-ExtraBold.ttf');
const FPS = 30;
const MAX_SPEECH = 19.0; // seconds of talking; the video adds ~1s for the closing wave

const args = process.argv.slice(2);
const flag = f => args.includes(f);
const opt = f => (args.includes(f) ? args[args.indexOf(f) + 1] : null);

// What the penguin talks about. One per video, avoiding the last few. Each
// idea also nudges the scene: time of day (skies) and what's on the bench (props).
const FORMATS = [
  { id: 'night_shift', tag: 'NIGHT SHIFT', skies: ['night', 'rain'], props: ['craft', 'cozy'],
    text: 'The penguin is finishing this piece late at night and talks us through it.' },
  { id: 'pov_order', tag: 'POV: YOU ORDERED', skies: ['day', 'sunset'], props: ['parcels'],
    text: 'Start with "POV: you ordered" this piece, then the penguin says what happens next: checking it over, wrapping it, sending it off.' },
  { id: 'show_and_tell', tag: 'SHOW AND TELL', props: ['cozy', 'craft'],
    text: 'The penguin proudly presents this one piece like a tiny show-and-tell, pointing out what makes it special.' },
  { id: 'packing', tag: 'PACKING ORDERS', skies: ['day', 'sunset'], props: ['parcels'],
    text: 'The penguin is packing orders and stops to talk about this one.' },
  { id: 'question', tag: 'YOU ASKED',
    text: 'The penguin answers one practical question people might have about this piece (what it is for, how it opens, what it is made of), using only facts from the description.' },
  { id: 'favorite', tag: 'STAFF PICK', props: ['cozy'],
    text: 'The penguin explains why this is one of its favorite pieces in the shop right now.' },
  { id: 'gift', tag: 'GIFT IDEA', skies: ['day', 'sunset', 'night'], props: ['parcels', 'cozy'],
    text: 'The penguin describes the exact kind of person this would make a perfect gift for, and why.' },
  { id: 'three_things', tag: '3 THINGS', props: ['craft', 'cozy'],
    text: 'The penguin gives three quick things to know about this piece, in a natural spoken rhythm.' },
  { id: 'rainy_day', tag: 'RAINY DAY PICK', skies: ['rain'], props: ['cozy'],
    text: 'It is raining outside the workshop; the penguin picks this piece as its cozy rainy-day favorite and says why.' },
  { id: 'making', tag: 'HOW IT’S MADE', skies: ['night', 'day'], props: ['craft'],
    text: 'The penguin explains how a piece like this is made by hand, only using steps and materials the description mentions.' },
];

const SKY_WORDS = { night: 'at night, moon in the window', sunset: 'at sunset', day: 'on a sunny morning', rain: 'on a rainy night' };
const WALLS = {
  night: [['#28304d', '#3a3f55'], ['#3b2f4a', '#4a4058'], ['#253a40', '#3b4a4c']],
  sunset: [['#8a5a6a', '#5d4650'], ['#b9785e', '#6b5148'], ['#6d5a8a', '#4f4560']],
  day: [['#8fa68e', '#b8a88f'], ['#e6d8c3', '#a89a86'], ['#8ea3b8', '#9a9a9a'], ['#e3b7a6', '#a8968a']],
  rain: [['#3c4a52', '#454c55'], ['#34404f', '#3e4450']],
};
const ACCENTS = ['#3f8f8a', '#c9564b', '#e0a23a', '#6b5ca5', '#4f7fbf', '#e48fa6', '#5f9e57'];

const pick = a => a[Math.floor(Math.random() * a.length)];
const sh = (cmd, a) => execFileSync(cmd, a, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

// ---------- look ----------
function pickLook(format) {
  const recent = readState('penguin_looks', []).slice(-3);
  const skies = format.skies || ['night', 'sunset', 'day', 'rain'];
  const sky = pickFresh(skies, recent.map(l => l.sky));
  const [wall, floor] = pick(WALLS[sky]);
  const look = {
    sky, wall, floor,
    props: pick(format.props || ['parcels', 'craft', 'cozy']),
    hat: pickFresh(['beanie', 'beret', 'none', 'beanie'], recent.map(l => l.hat)),
    neck: pickFresh(['scarf', 'bowtie', 'none'], recent.map(l => l.neck)),
    glasses: Math.random() < 0.35,
    accent: pickFresh(ACCENTS, recent.map(l => l.accent)),
    seed: Math.floor(Math.random() * 1e6),
  };
  pushRecent('penguin_looks', look, 10);
  return look;
}

// ---------- script ----------
async function writeScript(listing, { shorter = false, prev = null } = {}) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const history = readState('penguin_history', []);
  const format = prev ? FORMATS.find(f => f.id === prev.format) : pickFresh(FORMATS, history.slice(-4).map(h => h.format));
  const look = prev ? prev.look : pickLook(format);
  const recentOpenings = history.slice(-8).map(h => h.script.split(/\s+/).slice(0, 6).join(' '));

  const prompt = `You write the voice lines for the Moon Penguin, the cartoon penguin mascot of TheMoonPenguinShop, a small handmade accessories shop (brass figures set in resin: pill boxes, compact mirrors, bag hooks, keychains). In the video the penguin sits at its workbench in its little workshop ${SKY_WORDS[look.sky]}, with this product on an easel beside it.

Product: ${listing.title}
${listing.price ? `Price: ${listing.price}` : ''}
${listing.description ? `Description: ${listing.description.substring(0, 900)}` : ''}

This video's idea: ${format.text}

Rules:
- The penguin speaks in first person, warm and a little playful. At most one penguin or moon pun.
- ${shorter ? '38-44' : '42-50'} words, 4-6 short sentences, written to be spoken aloud in under 20 seconds. Punchy: the first sentence is a hook that makes someone stop scrolling.
- Mention that it is handmade, and at least one concrete detail that is true according to the description.
- Do not invent facts: no numbers of orders or sales, no customers or reviews, no materials or sizes the description does not give.
- End with a short call to action to shop it now, e.g. "It's in the shop now." Never mention a link, the bio, a website or Etsy: this video also goes to TikTok, where that breaks TikTok Shop rules.
- Do not open with an interjection. Never use: ${BANNED_PHRASES.map(p => `"${p}"`).join(', ')}.
- Do not start with "Night shift", "Tonight" or "Welcome", or like any of these recent scripts:
${recentOpenings.length ? recentOpenings.map(o => `  - "${o}..."`).join('\n') : '  (none yet)'}
- No emojis, hashtags or stage directions.

Reply with JSON only: {"script": "...", "tag": "2-4 WORD ON-SCREEN TITLE IN CAPS"}. A good tag for this idea would be like "${format.tag}".`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const msg = await client.messages.create({ model: MODEL, max_tokens: 4000, messages: [{ role: 'user', content: prompt }] });
    const raw = textFromMessage(msg);
    let out;
    try {
      out = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    } catch {
      console.warn(`   Script reply was not JSON (${msg.stop_reason}: ${raw.slice(0, 120)}), retrying (${attempt}/3)`);
      continue;
    }
    const banned = findBanned(out.script || '');
    if (out.script && !banned.length) {
      return { script: out.script.trim(), tag: (out.tag || format.tag).toUpperCase().slice(0, 28), format: format.id, look };
    }
    console.warn(`   Script problem (${banned.join(', ') || 'empty'}), retrying (${attempt}/3)`);
  }
  throw new Error('Could not get a usable penguin script');
}

// ---------- voice ----------
function duration(file) {
  return parseFloat(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));
}

// Only for testing without ElevenLabs: the Mac's built-in voice, with word
// times spread over the speech by letter count.
function macVoice(script, dir) {
  const aiff = path.join(dir, 'voice.aiff');
  const wav = path.join(dir, 'voice.wav');
  sh('say', ['-v', 'Samantha', '-r', '185', '-o', aiff, script]);
  sh('ffmpeg', ['-v', 'error', '-y', '-i', aiff, '-ar', '44100', wav]);
  const words = script.split(/\s+/).filter(Boolean);
  const total = words.reduce((n, w) => n + w.length + 1 + (/[.?!,]$/.test(w) ? 4 : 0), 0);
  const dur = duration(wav) - 0.1;
  let t = 0.05;
  const timed = words.map(w => {
    const d = dur * (w.length + 1 + (/[.?!,]$/.test(w) ? 4 : 0)) / total;
    const o = { text: w, start: t, end: t + d * 0.85 };
    t += d;
    return o;
  });
  return { audio: wav, words: timed, voice: 'mac' };
}

async function makeVoice(script, dir) {
  if (process.env.ELEVENLABS_API_KEY) {
    try {
      const mp3 = await generateVoiceover(script, {
        voiceId: process.env.PENGUIN_VOICE_ID || undefined,
        style: 0.55, stability: 0.35, speed: 1.08,
      });
      const wordsFile = `${mp3}.words.json`;
      if (!fs.existsSync(wordsFile)) throw new Error('ElevenLabs gave no word timings');
      const audio = path.join(dir, 'voice.mp3');
      fs.copyFileSync(mp3, audio);
      return { audio, words: JSON.parse(fs.readFileSync(wordsFile, 'utf8')), voice: 'elevenlabs' };
    } catch (e) {
      if (!flag('--mac-voice')) throw e;
      console.warn(`⚠️  ElevenLabs failed (${e.message}), using the Mac voice`);
    }
  } else if (!flag('--mac-voice')) {
    throw new Error('ELEVENLABS_API_KEY is not set (add the sk_ key to .env, or pass --mac-voice for a test)');
  }
  return macVoice(script, dir);
}

// Plays the voice slightly faster (pitch stays the same) and moves the word
// times to match.
function speedUp(voiced, factor, dir) {
  const out = path.join(dir, 'voice_fit.wav');
  sh('ffmpeg', ['-v', 'error', '-y', '-i', voiced.audio, '-filter:a', `atempo=${factor.toFixed(4)}`, out]);
  console.log(`   ⏩ voice sped up ${Math.round((factor - 1) * 100)}% to fit`);
  return { ...voiced, audio: out, words: voiced.words.map(w => ({ ...w, start: w.start / factor, end: w.end / factor })) };
}

// One 0..1 loudness value per video frame, for the beak.
function loudness(audio, frames) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', audio, '-ac', '1', '-ar', '3000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const x = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  const per = 3000 / FPS;
  const amp = [];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    let n = 0;
    for (let i = f * per; i < (f + 1) * per && i < x.length; i++) { s += x[i] * x[i]; n++; }
    amp.push(n ? Math.sqrt(s / n) : 0);
  }
  const sorted = [...amp].sort((a, b) => a - b);
  const top = sorted[Math.floor(sorted.length * 0.97)] || 1;
  return amp.map(a => Math.round(Math.min(1, a / top) * 1000) / 1000);
}

// ---------- shots ----------
// Cut at sentence starts (merging very short ones, splitting long ones), show
// the product on the sentence that names it, and vary the other angles.
function planShots(words, listing, frames) {
  const sentences = [];
  let cur = null;
  for (const w of words) {
    if (!cur) cur = { start: w.start, end: w.end, words: [] };
    cur.words.push(w);
    cur.end = w.end;
    if (/[.?!]["”']?$/.test(w.text)) { sentences.push(cur); cur = null; }
  }
  if (cur) sentences.push(cur);

  const cuts = [];
  for (const s of sentences) {
    if (cuts.length && s.start - cuts[cuts.length - 1].start < 1.6) {
      cuts[cuts.length - 1].text += ' ' + s.words.map(w => w.text).join(' ');
      continue;
    }
    if (s.end - s.start > 5.5) {
      const mid = s.words[Math.floor(s.words.length / 2)];
      cuts.push({ start: s.start, text: s.words.map(w => w.text).join(' ') });
      cuts.push({ start: mid.start, text: '' });
    } else {
      cuts.push({ start: s.start, text: s.words.map(w => w.text).join(' ') });
    }
  }

  const keywords = listing.title.toLowerCase().split(/[^a-z]+/)
    .filter(w => w.length > 3 && !['handmade', 'with', 'brass', 'resin', 'gift', 'cute', 'for', 'and', 'vintage'].includes(w));
  const names = c => keywords.some(k => c.text.toLowerCase().includes(k)) || /\bthis (one|piece|little)\b/i.test(c.text);
  let productAt = cuts.findIndex((c, i) => i > 0 && names(c));
  if (productAt < 0) productAt = Math.min(1, cuts.length - 1);

  const others = ['face', 'side', 'right', 'face', 'top', 'side'].sort(() => Math.random() - 0.5);
  let o = 0;
  const shots = cuts.map((c, i) => {
    let cam;
    if (i === 0) cam = 'wide';
    else if (i === productAt) cam = 'product';
    else if (i === cuts.length - 1) cam = 'wide';
    else if (cuts.length > 5 && i === Math.round(cuts.length * 0.65) && Math.abs(i - productAt) > 1) cam = 'product';
    else cam = others[o++ % others.length];
    return { start: i === 0 ? 1 : Math.round(c.start * FPS) + 1, cam };
  });
  // never the same angle twice in a row
  for (let i = 1; i < shots.length; i++) {
    if (shots[i].cam === shots[i - 1].cam) shots[i].cam = shots[i].cam === 'face' ? 'right' : 'face';
  }
  const last = sentences[sentences.length - 1];
  return { shots: shots.filter(s => s.start < frames), wave: Math.round(last.start * FPS) + 1 };
}

// ---------- render ----------
async function productImage(listing, dir) {
  const res = await axios.get(listing.imageUrl, { responseType: 'arraybuffer', timeout: 30000 });
  const img = sharp(Buffer.from(res.data));
  const { width, height } = await img.metadata();
  // trim some of the margin around the piece so it reads from a distance
  const w = Math.round(width * 0.8);
  const h = Math.round(height * 0.8);
  const out = path.join(dir, 'product.png');
  await img.extract({ left: Math.round((width - w) / 2), top: Math.round((height - h) / 2), width: w, height: h })
    .resize({ width: 1200, withoutEnlargement: true }).png().toFile(out);
  return out;
}

function runBlender(config, dir, frames) {
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(config));
  return new Promise((resolve, reject) => {
    const p = spawn(BLENDER, ['-b', '-P', path.join(ROOT, 'blender', 'penguin_scene.py'), '--', cfgFile]);
    let log = '';
    p.stdout.on('data', d => { log = (log + d).slice(-4000); });
    p.stderr.on('data', d => { log = (log + d).slice(-4000); });
    const started = Date.now();
    const timer = setInterval(() => {
      const done = fs.existsSync(config.out) ? fs.readdirSync(config.out).filter(f => f.startsWith('f_')).length : 0;
      const mins = (Date.now() - started) / 60000;
      const left = done ? (mins / done) * (frames - done) : null;
      console.log(`   🎨 ${done}/${frames} frames${left !== null ? `, about ${Math.ceil(left)} min left` : ''}`);
    }, 60000);
    p.on('close', code => {
      clearInterval(timer);
      if (code === 0 && !/Traceback|Error:/.test(log)) resolve();
      else reject(new Error(`Blender failed (exit ${code}):\n${log.slice(-1500)}`));
    });
  });
}

function esc(t) {
  return t.replace(/\\/g, '\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/,/g, '\\,').replace(/%/g, '\\%');
}

function compose({ dir, frames, audio, words, tag, out, width }) {
  const k = width / 1080; // sizes below are for 1080-wide video
  const tracks = fs.readdirSync(ROOT).filter(f => /^\d+\.mp3$/.test(f));
  const music = tracks.length ? path.join(ROOT, pick(tracks)) : null;
  const len = frames / FPS;
  const filters = [
    `drawtext=fontfile='${FONT}':text='${esc(tag)}':fontsize=${Math.round(40 * k)}:fontcolor=white:box=1:boxcolor=black@0.85:boxborderw=${Math.round(22 * k)}:x=(w-tw)/2:y=${Math.round(170 * k)}`,
  ];
  words.forEach((w, i) => {
    const text = w.text.replace(/^[^\w$'’]+|[^\w$'’%]+$/g, '');
    if (!text) return;
    const next = words[i + 1];
    const end = next && next.start - w.end < 0.35 ? next.start : w.end + 0.15;
    filters.push(`drawtext=fontfile='${FONT}':text='${esc(text)}':fontsize=${Math.round(Math.min(92, 1500 / text.length) * k)}:fontcolor=white:borderw=${Math.round(8 * k)}:bordercolor=black:` +
      `x=(w-tw)/2:y=h*0.62:enable='between(t,${w.start.toFixed(3)},${end.toFixed(3)})'`);
  });
  filters.push(`drawtext=fontfile='${FONT}':text='shop it now':fontsize=${Math.round(46 * k)}:fontcolor=white:borderw=${Math.round(5 * k)}:bordercolor=black:` +
    `x=(w-tw)/2:y=h*0.84:enable='gte(t,${(len - 2.2).toFixed(2)})'`);
  const filterScript = path.join(dir, 'filters.txt');
  const audioGraph = music
    ? `[1:a]apad[v1];[2:a]volume=0.07,afade=t=out:st=${(len - 1.5).toFixed(2)}:d=1.5[m];[v1][m]amix=inputs=2:duration=first:normalize=0[a]`
    : '[1:a]apad[a]';
  fs.writeFileSync(filterScript, `[0:v]${filters.join(',')}[v];${audioGraph}`);
  const inputs = ['-framerate', String(FPS), '-i', path.join(dir, 'frames', 'f_%04d.png'), '-i', audio];
  if (music) inputs.push('-i', music);
  sh('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex_script', filterScript, '-map', '[v]', '-map', '[a]',
    '-t', len.toFixed(3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '21', '-preset', 'slow',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out]);
}

// ---------- one video ----------
async function makeVideo(listing) {
  const id = listingIdOf(listing) || String(Date.now());
  console.log(`\n🐧 Penguin video for: ${listing.title} (${id})`);
  const dir = path.join(WORK, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });

  // Aim for about 20 seconds (what TikTok and Reels favor): rewrite shorter
  // if the voice runs long, then speed it up a touch if it's still over.
  let written = await writeScript(listing);
  let voiced;
  for (let attempt = 1; ; attempt++) {
    console.log(`📝 [${written.format} | ${written.look.sky}, ${written.look.props}] ${written.tag}: ${written.script}`);
    voiced = await makeVoice(written.script, dir);
    const len = voiced.words[voiced.words.length - 1].end;
    if (len <= MAX_SPEECH || attempt === 3) break;
    if (len <= MAX_SPEECH * 1.12) { voiced = speedUp(voiced, len / MAX_SPEECH, dir); break; }
    console.log(`   ${len.toFixed(1)}s is too long, asking for a shorter script`);
    written = await writeScript(listing, { shorter: true, prev: written });
  }
  const lenNow = voiced.words[voiced.words.length - 1].end;
  if (lenNow > MAX_SPEECH) voiced = speedUp(voiced, Math.min(1.12, lenNow / MAX_SPEECH), dir);
  const { script, tag, format, look } = written;
  const { audio, words, voice } = voiced;
  const speechEnd = words[words.length - 1].end;
  const frames = Math.ceil((speechEnd + 0.9) * FPS);
  console.log(`🎙️  ${voice} voice, ${(frames / FPS).toFixed(1)}s, ${words.length} words`);

  const amp = loudness(audio, frames);
  const { shots, wave } = planShots(words, listing, frames);
  console.log(`🎥 Shots: ${shots.map(s => `${s.cam}@${(s.start / FPS).toFixed(1)}s`).join(', ')}`);
  const product = await productImage(listing, dir);

  const fast = flag('--fast');
  await runBlender({
    product, amp, shots, wave, look, font: FONT, out: path.join(dir, 'frames'),
    width: fast ? 720 : 1080, height: fast ? 1280 : 1920, samples: fast ? 8 : 16,
    blend: flag('--keep') ? path.join(dir, 'scene.blend') : undefined,
  }, dir, frames);

  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  const out = path.join(QUEUE_DIR, `${id}.mp4`);
  compose({ dir, frames, audio, words, tag, out, width: fast ? 720 : 1080 });
  const { title, price, listingUrl, imageUrl, description } = listing;
  fs.writeFileSync(path.join(QUEUE_DIR, `${id}.json`), JSON.stringify({
    listing: { id: listing.id, _listingId: id, title, price, listingUrl, imageUrl, description: (description || '').slice(0, 1500) },
    script, tag, format, look, voice, createdAt: new Date().toISOString(),
  }, null, 2));
  pushRecent('penguin_history', { format, script, listing: id, at: new Date().toISOString() }, 20);
  if (!flag('--keep')) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`✅ Saved ${path.relative(ROOT, out)}${voice === 'mac' ? '  (Mac test voice: do not post this one)' : ''}`);
  return out;
}

async function main() {
  if (!fs.existsSync(BLENDER)) throw new Error(`Blender not found at ${BLENDER} (set BLENDER_PATH)`);
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');
  const listings = await getActiveListings();
  let chosen;
  const want = opt('--listing');
  if (want) {
    chosen = listings.filter(l => listingIdOf(l) === want || (l.listingUrl || '').includes(want));
    if (!chosen.length) throw new Error(`Listing ${want} is not among the ${listings.length} active listings`);
  } else {
    const done = new Set(fs.existsSync(QUEUE_DIR) ? fs.readdirSync(QUEUE_DIR).map(f => f.split('.')[0]) : []);
    const fresh = listings.filter(l => !done.has(listingIdOf(l)));
    const pool = fresh.length ? fresh : listings;
    chosen = pool.sort(() => Math.random() - 0.5).slice(0, parseInt(opt('--count') || '1', 10));
  }
  for (const l of chosen) {
    try {
      await makeVideo(l);
    } catch (e) {
      console.error(`❌ ${l.title}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });

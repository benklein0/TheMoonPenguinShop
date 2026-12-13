#!/usr/bin/env node
// scripts/make-music.js
// Makes the background music for the reels with ElevenLabs Music, so every
// track is licensed for business use (paid ElevenLabs plans include
// commercial use) and TikTok/Instagram can post the video's own audio.
//
//   node scripts/make-music.js            make 8 tracks in tmp/music_new/ to listen to
//   node scripts/make-music.js --install  replace 1.mp3, 2.mp3... with them
//
// The ElevenLabs API key needs the "Music generation" permission
// (elevenlabs.io → Developers → API Keys → edit the key).

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'music_new');
const LENGTH_MS = 60000; // longest reel is about a minute

const BASE = 'Instrumental background music for short videos of handmade brass and resin accessories. ' +
  'No vocals, no big drops or sudden changes, steady energy, mixed to sit quietly under a voiceover.';
const STYLES = [
  'Plucky acoustic guitar, soft glockenspiel and gentle hand percussion, warm and cozy, about 100 BPM.',
  'Playful pizzicato strings and light marimba, whimsical and curious, about 110 BPM.',
  'Mellow lo-fi beat with warm Rhodes piano and vinyl crackle, relaxed, about 85 BPM.',
  'Dreamy celesta and music box over soft synth pads, magical and starry, about 90 BPM.',
  'Bright ukulele, claps and whistling-style synth lead, sunny and cheerful, about 115 BPM.',
  'Light jazzy brushed drums, upright bass and vibraphone, elegant boutique feel, about 95 BPM.',
  'Gentle indie-folk fingerpicked guitar with soft piano, heartfelt and handmade, about 92 BPM.',
  'Bouncy retro bossa nova with nylon guitar and shaker, chic and breezy, about 105 BPM.',
];

async function make() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set (.env)');
  fs.mkdirSync(OUT, { recursive: true });
  for (let i = 0; i < STYLES.length; i++) {
    const file = path.join(OUT, `${i + 1}.mp3`);
    if (fs.existsSync(file)) { console.log(`⏭️  ${i + 1}.mp3 already made`); continue; }
    console.log(`🎵 Making track ${i + 1}/${STYLES.length}: ${STYLES[i]}`);
    try {
      const res = await axios.post('https://api.elevenlabs.io/v1/music', {
        prompt: `${BASE} ${STYLES[i]}`,
        music_length_ms: LENGTH_MS,
        model_id: 'music_v1',
        force_instrumental: true,
      }, { headers: { 'xi-api-key': key }, responseType: 'arraybuffer', timeout: 300000 });
      fs.writeFileSync(file, res.data);
    } catch (err) {
      const body = err.response ? Buffer.from(err.response.data).toString() : err.message;
      if (/music_generation/.test(body)) throw new Error('the API key needs the "Music generation" permission (elevenlabs.io → Developers → API Keys)');
      throw new Error(`ElevenLabs refused track ${i + 1}: ${body.slice(0, 300)}`);
    }
  }
  console.log(`\n✅ Tracks are in tmp/music_new/. Listen, delete any you don't like, then run with --install.`);
}

function install() {
  const tracks = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter(f => /\.mp3$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b)) : [];
  if (!tracks.length) throw new Error('no tracks in tmp/music_new/ -- run without --install first');
  for (const f of fs.readdirSync(ROOT).filter(f => /^\d+\.mp3$/.test(f))) fs.unlinkSync(path.join(ROOT, f));
  tracks.forEach((f, i) => fs.copyFileSync(path.join(OUT, f), path.join(ROOT, `${i + 1}.mp3`)));
  console.log(`✅ Installed ${tracks.length} tracks as 1.mp3-${tracks.length}.mp3. Commit and push them.`);
}

(process.argv.includes('--install') ? Promise.resolve().then(install) : make())
  .catch(err => { console.error(`❌ ${err.message}`); process.exit(1); });

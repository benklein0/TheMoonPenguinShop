#!/usr/bin/env node
// scripts/tiktok-auth.js
// One-time TikTok sign-in so the poster can send reels to your TikTok inbox.
// Run it on your own computer:
//
//   TIKTOK_CLIENT_KEY=... TIKTOK_CLIENT_SECRET=... node scripts/tiktok-auth.js
//
// (or run it bare and paste the two values when asked). Add --save to keep
// the sign-in in data/tiktok_token.json (where src/tiktok.js looks) instead
// of printing the token: for screen recordings, and for
// scripts/tiktok-send-test.js on this computer.
// It opens TikTok's
// "allow access" page; you approve, TikTok sends you to
// themoonpenguinshop.com/tiktok-callback.html, and you paste the code shown
// there back in here. The script prints a TIKTOK_REFRESH_TOKEN to put in
// Railway's variables. The poster keeps itself signed in from there
// (src/tiktok.js); run this again only if the logs say the sign-in expired.
//
// Before the first run, in your app on https://developers.tiktok.com:
//   - add the products Login Kit and Content Posting API
//   - add the scopes user.info.basic and video.upload
//   - add this exact redirect URI under Login Kit:
//       https://themoonpenguinshop.com/tiktok-callback.html
//   - while the app is unreviewed, use the Sandbox tab and add your TikTok
//     account as a target user (and use the sandbox client key/secret)
//
// No dependencies -- needs Node 18+ (built-in fetch).

const crypto = require('crypto');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SAVE = process.argv.includes('--save');
const TOKEN_FILE = path.join(__dirname, '..', 'data', 'tiktok_token.json');

const REDIRECT_URI = 'https://themoonpenguinshop.com/tiktok-callback.html';
const SCOPES = ['user.info.basic', 'video.upload'];
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';

function ask(rl, question) {
  return new Promise(resolve => rl.question(question, answer => resolve(answer.trim())));
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  let clientKey = (process.env.TIKTOK_CLIENT_KEY || '').trim();
  if (!clientKey) clientKey = await ask(rl, 'TikTok client key (from developers.tiktok.com): ');
  let clientSecret = (process.env.TIKTOK_CLIENT_SECRET || '').trim();
  if (!clientSecret) clientSecret = await ask(rl, 'TikTok client secret: ');
  if (!clientKey || !clientSecret) { console.error('Need both the client key and secret.'); process.exit(1); }

  const state = crypto.randomBytes(12).toString('hex');
  const authUrl = 'https://www.tiktok.com/v2/auth/authorize/?' + new URLSearchParams({
    client_key: clientKey,
    scope: SCOPES.join(','),
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    state,
  }).toString();

  console.log('\n1. Opening TikTok in your browser. If it does not open, visit:\n');
  console.log('   ' + authUrl + '\n');
  if (process.platform === 'darwin') execFile('open', [authUrl], () => {});
  console.log('2. Sign in with the shop\'s TikTok account and tap "Continue" / "Authorize".');
  console.log('3. Copy the code shown on the Moon Penguin page and paste it below.\n');

  const pasted = await ask(rl, 'Code: ');
  rl.close();
  const [code, returnedState] = pasted.split(/\s+/);
  if (!code) { console.error('No code pasted.'); process.exit(1); }
  if (returnedState && returnedState !== state) {
    console.error('That code came from a different sign-in attempt. Run the script again and use the newest code.');
    process.exit(1);
  }

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token) {
    console.error(`\nTikTok rejected the code (HTTP ${res.status}): ${body.error_description || body.error || JSON.stringify(body)}`);
    console.error('Codes expire quickly and work once -- run the script again for a fresh one.');
    process.exit(1);
  }
  if (!String(body.scope || '').includes('video.upload')) {
    console.warn(`\n⚠️  TikTok granted "${body.scope}" without video.upload -- check the app's scopes before relying on this.`);
  }

  // Show which TikTok account this is, so drafts don't go to the wrong one.
  try {
    const me = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=display_name', {
      headers: { Authorization: `Bearer ${body.access_token}` },
    }).then(r => r.json());
    const name = me.data?.user?.display_name;
    if (name) console.log(`\nSigned in as the TikTok account: ${name}  (drafts will go to this account)`);
  } catch {
    // Only a confirmation; the token is still good.
  }

  if (SAVE) {
    // Same shape src/tiktok.js saves; seed_refresh null so an empty
    // TIKTOK_REFRESH_TOKEN doesn't replace it.
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({
      access_token: body.access_token, refresh_token: body.refresh_token,
      expires_at: Date.now() + (body.expires_in || 0) * 1000 - 60000, seed_refresh: null,
    }, null, 2));
    console.log(`\n✅ Signed in. Saved to ${path.relative(process.cwd(), TOKEN_FILE)} (not shown here).`);
    process.exit(0);
  }

  console.log('\n✅ Signed in. In Railway → your service → Variables, set:\n');
  console.log(`   TIKTOK_CLIENT_KEY    = ${clientKey}`);
  console.log('   TIKTOK_CLIENT_SECRET = (the secret you used above)');
  console.log(`   TIKTOK_REFRESH_TOKEN = ${body.refresh_token}\n`);
  console.log('Then deploy. The poster keeps the sign-in fresh from there.');
})().catch(e => { console.error(e); process.exit(1); });

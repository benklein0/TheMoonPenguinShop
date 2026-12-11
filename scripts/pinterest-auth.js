#!/usr/bin/env node
// scripts/pinterest-auth.js
// Reconnects the poster to Pinterest. Run it on your own computer:
//
//   node scripts/pinterest-auth.js
//
// It asks for the Pinterest app's App ID and secret key (developers.pinterest.com
// -> My apps), opens Pinterest's "allow access" page, and after you approve,
// Pinterest sends you to themoonpenguinshop.com/pinterest-callback.html. Paste
// the code shown there back in here. The script prints a PINTEREST_REFRESH_TOKEN
// (and access token) for Railway; the poster keeps itself signed in from there
// (src/pinterest.js).
//
// Before the first run, add this exact redirect URI to the app on
// developers.pinterest.com (My apps -> your app -> Configure -> Redirect URIs):
//   https://themoonpenguinshop.com/pinterest-callback.html
//
// No dependencies -- needs Node 18+ (built-in fetch).

const crypto = require('crypto');
const readline = require('readline');
const { execFile } = require('child_process');

const REDIRECT_URI = 'https://themoonpenguinshop.com/pinterest-callback.html';
// Pinning needs boards:write as well as pins:write; the _secret scopes cover a secret board.
const SCOPES = ['boards:read', 'boards:write', 'boards:read_secret', 'boards:write_secret', 'pins:read', 'pins:write', 'pins:read_secret', 'pins:write_secret', 'user_accounts:read'];
const TOKEN_URL = 'https://api.pinterest.com/v5/oauth/token';

function ask(rl, question) {
  return new Promise(resolve => rl.question(question, answer => resolve(answer.trim())));
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  let appId = (process.env.PINTEREST_CLIENT_ID || '').trim();
  if (!appId) appId = await ask(rl, 'Pinterest App ID: ');
  let secret = (process.env.PINTEREST_CLIENT_SECRET || '').trim();
  if (!secret) secret = await ask(rl, 'Pinterest App secret key: ');
  if (!appId || !secret) { console.error('Need both the App ID and the secret key.'); process.exit(1); }

  const state = crypto.randomBytes(12).toString('hex');
  const authUrl = 'https://www.pinterest.com/oauth/?' + new URLSearchParams({
    client_id: appId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
  }).toString();

  console.log('\n1. Opening Pinterest in your browser. If it does not open, visit:\n');
  console.log('   ' + authUrl + '\n');
  if (process.platform === 'darwin') execFile('open', [authUrl], () => {});
  console.log('2. Sign in with the shop\'s Pinterest account and click "Give access".');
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
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${appId}:${secret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      continuous_refresh: 'true',
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token) {
    console.error(`\nPinterest rejected the code (HTTP ${res.status}): ${body.message || body.error_description || body.error || JSON.stringify(body)}`);
    console.error('Codes expire quickly and work once -- run the script again for a fresh one.');
    process.exit(1);
  }

  console.log('\n✅ Signed in. In Railway → your service → Variables, set (replacing the old values):\n');
  console.log(`   PINTEREST_REFRESH_TOKEN = ${body.refresh_token}`);
  console.log(`   PINTEREST_ACCESS_TOKEN  = ${body.access_token}\n`);
  console.log('Check PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET there match the App ID and secret you used.');
  console.log('Then deploy. The poster keeps the sign-in fresh from there.');
})().catch(e => { console.error(e); process.exit(1); });

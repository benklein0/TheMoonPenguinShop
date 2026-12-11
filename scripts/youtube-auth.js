#!/usr/bin/env node
// scripts/youtube-auth.js
// One-time YouTube sign-in so the poster can upload Shorts. Run it on your
// own computer:
//
//   node scripts/youtube-auth.js
//
// It asks for the OAuth Client ID and Client secret, opens Google's sign-in
// page, and catches the answer itself on http://127.0.0.1 (nothing to copy
// back). Pick the shop's YouTube channel when Google asks which account or
// channel to use. It prints YOUTUBE_REFRESH_TOKEN for Railway's variables.
//
// Before the first run, at https://console.cloud.google.com:
//   - create (or pick) a project and enable "YouTube Data API v3"
//   - OAuth consent screen (Google Auth Platform): External, add your Google
//     account as a test user, then "Publish app" so the sign-in doesn't
//     expire after 7 days (an unverified app is fine for your own channel;
//     Google just shows a "hasn't verified this app" warning: Advanced ->
//     Go to ... to continue)
//   - Clients -> Create client -> Application type "Desktop app"
//
// No dependencies -- needs Node 18+ (built-in fetch).

const crypto = require('crypto');
const http = require('http');
const readline = require('readline');
const { execFile } = require('child_process');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly', // to show which channel you picked
];

function ask(rl, question) {
  return new Promise(resolve => rl.question(question, answer => resolve(answer.trim())));
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const clientId = (process.env.YOUTUBE_CLIENT_ID || '').trim() || await ask(rl, 'Google OAuth Client ID: ');
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET || '').trim() || await ask(rl, 'Google OAuth Client secret: ');
  rl.close();
  if (!clientId || !clientSecret) {
    console.error('Need both the Client ID and the Client secret.');
    process.exit(1);
  }
  if (!clientId.endsWith('.apps.googleusercontent.com')) {
    console.warn('Note: Client IDs normally end in .apps.googleusercontent.com -- check you copied the Client ID.');
  }

  const state = b64url(crypto.randomBytes(16));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

  // Desktop-app clients may redirect to any port on 127.0.0.1.
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${server.address().port}/`;

  const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });

  const codePromise = new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const url = new URL(req.url, redirectUri);
      if (url.pathname !== '/') { res.writeHead(404); res.end(); return; }
      const err = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const ok = code && url.searchParams.get('state') === state;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ok
        ? '<h2>Signed in. You can close this tab and go back to the Terminal.</h2>'
        : `<h2>Sign-in didn't finish${err ? `: ${err}` : ''}. Go back to the Terminal.</h2>`);
      server.close();
      if (ok) resolve(code);
      else reject(new Error(err ? `Google said: ${err}` : 'The sign-in answer did not match this run; run the script again.'));
    });
  });

  console.log('\nOpening Google sign-in in your browser. If it does not open, paste this link into it:\n');
  console.log(authUrl + '\n');
  console.log('Pick the account that owns the shop\'s YouTube channel (and the channel itself if asked).');
  console.log('If Google says the app "hasn\'t been verified", click Advanced -> Go to ... (unsafe) -- it is your own app.\n');
  execFile('open', [authUrl], () => {});

  let code;
  try {
    code = await Promise.race([
      codePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out after 10 minutes waiting for the sign-in.')), 10 * 60 * 1000)),
    ]);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const tokens = await tokenRes.json();
  if (!tokenRes.ok || !tokens.refresh_token) {
    console.error('Google rejected the sign-in:', tokens.error_description || tokens.error || JSON.stringify(tokens));
    if (tokenRes.ok && !tokens.refresh_token) {
      console.error('No refresh token came back. Remove the app at https://myaccount.google.com/permissions and run this again.');
    }
    process.exit(1);
  }
  if (!String(tokens.scope || '').includes('youtube.upload')) {
    console.error('The YouTube upload permission was not granted. Run this again and tick every box on the consent page.');
    process.exit(1);
  }

  try {
    const ch = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }).then(r => r.json());
    const c = ch.items?.[0];
    if (c) console.log(`\nSigned in to the YouTube channel: ${c.snippet.title}`);
    else console.warn('\nWarning: this Google account has no YouTube channel. Uploads will fail until you sign in with the channel\'s account (or pick the channel when asked).');
  } catch {
    // Channel lookup is only a confirmation; the token is still good.
  }

  console.log('\nAdd these three variables to the poster in Railway:\n');
  console.log(`YOUTUBE_CLIENT_ID = ${clientId}`);
  console.log('YOUTUBE_CLIENT_SECRET = (the Client secret you just entered)');
  console.log(`YOUTUBE_REFRESH_TOKEN = ${tokens.refresh_token}\n`);
})().catch(e => {
  console.error(e.message);
  process.exit(1);
});

#!/usr/bin/env node
// scripts/facebook-page-token.js
// Turns a short-lived token from Graph API Explorer into the Moon Penguin
// Page's own token that doesn't expire, for posting Reels to Facebook.
// Run it on your own computer:
//
//   node scripts/facebook-page-token.js
//
// Before running: developers.facebook.com -> Tools -> Graph API Explorer:
//   - Meta App: MoonpenguinPoster
//   - User or Page: User Token
//   - Permissions: pages_show_list, pages_read_engagement, pages_manage_posts
//   - Generate Access Token, approve, copy the token
// Your Facebook account must be an admin of the Page.
//
// The script asks for the app's App ID and App secret (App settings -> Basic),
// swaps the token for a long-lived one, reads the Page token from it (Page
// tokens made from a long-lived user token don't expire), and prints
// FB_PAGE_POST_TOKEN for Railway.
//
// No dependencies -- needs Node 18+ (built-in fetch).

const readline = require('readline');

const GRAPH = 'https://graph.facebook.com/v25.0';
const PAGE_ID = process.env.FB_PAGE_ID || '1252137044657970';

function ask(rl, q) {
  return new Promise(resolve => rl.question(q, a => resolve(a.trim())));
}

async function get(path, params) {
  const res = await fetch(`${GRAPH}${path}?${new URLSearchParams(params)}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.error ? `${body.error.message} (code ${body.error.code})` : `HTTP ${res.status}`);
  return body;
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const appId = (process.env.FB_APP_ID || '').trim() || await ask(rl, 'App ID (App settings → Basic): ');
  const appSecret = (process.env.FB_APP_SECRET || '').trim() || await ask(rl, 'App secret (App settings → Basic → Show): ');
  const shortToken = await ask(rl, 'Token from Graph API Explorer: ');
  rl.close();
  if (!appId || !appSecret || !shortToken) { console.error('Need the App ID, App secret and token.'); process.exit(1); }

  // 1. Short-lived user token (about 1 hour) -> long-lived (about 60 days).
  const long = await get('/oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: shortToken,
  });

  // A Page token (Explorer's "User or Page" set to the Page) can't list
  // Pages, and one made from a short-lived token expires within hours.
  const me = await get('/me', { fields: 'id,name', access_token: long.access_token });
  if (me.id === PAGE_ID || !(await get('/debug_token', { input_token: long.access_token, access_token: `${appId}|${appSecret}` })).data?.type?.match(/USER/)) {
    console.error(`\nThat is a Page token ("${me.name}"), not a User token.`);
    console.error('In Graph API Explorer, set "User or Page" to "User Token", click Generate Access Token, and run this again.');
    process.exit(1);
  }

  // 2. The Pages this account manages, with each Page's own token.
  const pages = await get('/me/accounts', { fields: 'id,name,access_token,tasks', access_token: long.access_token, limit: 100 });
  const page = (pages.data || []).find(p => p.id === PAGE_ID);
  if (!page) {
    const names = (pages.data || []).map(p => `${p.name} (${p.id})`).join(', ') || 'none';
    console.error(`\nThis account can't see Page ${PAGE_ID}. Pages it manages: ${names}.`);
    console.error('Use a Facebook account that is an admin of the Moon Penguin Page, and tick pages_show_list in Graph API Explorer.');
    process.exit(1);
  }
  if (page.tasks && !page.tasks.includes('CREATE_CONTENT')) {
    console.warn(`\n⚠️  Your role on "${page.name}" can't create content (${page.tasks.join(', ')}). Posting will fail.`);
  }

  // 3. Check the Page token's permissions and expiry.
  const dbg = await get('/debug_token', { input_token: page.access_token, access_token: `${appId}|${appSecret}` });
  const info = dbg.data || {};
  const scopes = info.scopes || [];
  const missing = ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'].filter(s => !scopes.includes(s));
  const expiry = !info.expires_at ? 'never' : new Date(info.expires_at * 1000).toISOString().slice(0, 10);

  console.log(`\n✅ Page token for "${page.name}" (expires: ${expiry}).`);
  if (missing.length) console.warn(`⚠️  Missing permissions: ${missing.join(', ')} -- tick them in Graph API Explorer and run this again.`);
  console.log('\nIn Railway → your service → Variables, add:\n');
  console.log(`   FB_PAGE_POST_TOKEN = ${page.access_token}\n`);
  console.log('Leave FB_PAGE_ACCESS_TOKEN as it is (it still handles Instagram trending audio). Then deploy.');
})().catch(e => { console.error(`\n❌ ${e.message}`); process.exit(1); });

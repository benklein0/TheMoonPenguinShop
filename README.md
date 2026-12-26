# 🐧 MoonPenguinPoster

Automatically posts TheMoonPenguinShop Etsy listings to Instagram Reels.

## How it works

1. Polls the Etsy RSS feed for new listings
2. Generates a caption + hashtags using Claude AI
3. Composes a 9:16 Reel:
   - **Listings with a video:** the real product footage (your own clip from
     `videos/own/<listing_id>.mp4` if there is one, otherwise the Etsy listing
     video), with an AI voiceover, captions that follow the voice, the product
     name and price, and "link in bio" at the end
   - **Listings without a video:** the product photo with motion, text and music
4. Posts to Instagram (Reel + Story) and the Facebook Page (Reel), then Pinterest

### Facebook

Needs `FB_PAGE_ID` and `FB_PAGE_POST_TOKEN`, the Page's own token
(`pages_manage_posts`, `pages_read_engagement`, `pages_show_list`); get one
with `node scripts/facebook-page-token.js`. Without it, the Page token is
looked up from `FB_PAGE_ACCESS_TOKEN`. Set
`POST_TO_FACEBOOK=false` to turn it off. Facebook captions swap "link in bio"
for a real link to the website.

### YouTube Shorts

Each reel is also uploaded to YouTube as a Short, right after Facebook. Needs
`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` and `YOUTUBE_REFRESH_TOKEN`; get
them with `node scripts/youtube-auth.js` (its header lists the Google Cloud
setup). `YOUTUBE_PRIVACY` can be `public` (default), `unlisted` or `private`;
`POST_TO_YOUTUBE=false` turns it off. Until the Google Cloud project passes
YouTube's API audit, YouTube keeps API uploads private: switch each Short to
Public in YouTube Studio, or apply for the audit at
https://support.google.com/youtube/contact/yt_api_form.

### TikTok

After each post you get an email with the TikTok caption, plus either:

- **"It's in your TikTok inbox"**: once TikTok is connected, the reel is sent
  there as a draft. Tap the notification in TikTok, paste the caption, post.
- **A link to the video**: until then, or if the upload fails. Open it on your
  phone → Share → Save Video → TikTok → + → pick it → paste the caption.
  Links last 14 days.

Email needs `RESEND_API_KEY` and `NOTIFY_EMAIL` (free at resend.com; until you
verify a domain there, Resend only delivers to your own Resend account email).
`TIKTOK_HANDOFF=false` turns the link + email off.

To get it as a phone notification instead of an email (caption, the product
to tag and its Etsy link): install the free ntfy app, subscribe to a topic name
nobody could guess, and set `NTFY_TOPIC` to that name in Railway. Email is then
only used if the notification fails. It comes as two notifications: what to
do and which TikTok Shop product to link, then a short TikTok version of the
caption on its own (long-press to copy).

**Automatic TikTok posts.** With `TIKTOK_AUTOPOST=true`, `src/tiktokAutopost.js`
posts to TikTok with no tap, through Buffer, and the drafts above stop. It makes
its own version of the reel that says "link in bio", once a day by default.
TikTok Shop gives strikes for "link in bio", so turn this off before selling
there again. To set it up: connect the TikTok account at buffer.com, make an
API key (Settings → API), put `BUFFER_API_KEY` in `.env`, and run
`node scripts/buffer-tiktok.js` to see the channel ID. Then set
`BUFFER_API_KEY`, `BUFFER_TIKTOK_CHANNEL_ID` and `TIKTOK_AUTOPOST=true` in
Railway. `TIKTOK_AUTOPOST_PER_DAY` changes how many. Pieces that aren't
confirmed in stock at the price shown are skipped.

**TikTok Shop products.** So the notification can name the right product to
link, export your products from Seller Center (Products → Manage products →
Export) and run `node scripts/tiktok-shop-import.js <export.xlsx>`, then
commit `tiktok-shop/products.json`. Re-run it when you add products.
`node scripts/tiktok-shop-sheet.js` lists the Etsy products not in TikTok Shop
yet, in bulk-upload columns (`tmp/tiktok-shop-to-add.csv`).

**Stock checks before posting.** The poster asks Etsy whether the piece is still
in stock before it makes a video, and again right before posting; if it sold,
nothing is posted anywhere. Queued Moon Penguin videos of sold pieces wait in
the queue. TikTok is stricter: it's skipped unless Etsy confirms the piece is in
stock at the price the video shows, and also if the matching TikTok Shop product
is switched off in `tiktok-shop/products.json`. If Etsy's API is down, the
website's hourly catalog is used (`src/stockCheck.js`).

**Keeping TikTok Shop in step with Etsy.** Every piece is one of a kind, so
when it sells on Etsy it has to come off TikTok. In Seller Center select
products → Batch edit → All information → download, until every product is
in a download (one export only takes so many, so it's 1–3 zips; always fresh
ones). Then run `node scripts/tiktok-shop-sync.js --prices`: with no file
names it picks up all of the newest downloads in ~/Downloads, skips products
that appear twice, and writes one `upload-…` file per category to
`tmp/tiktok-shop-sync/`. Upload all of those (Batch edit → Upload). Sold or
removed pieces are set Deactivated, restocked ones Live, prices copied from
Etsy. `report.csv` there lists what changed and what couldn't be matched.

To connect TikTok drafts, see the setup notes at the top of
`scripts/tiktok-auth.js`, then run it once and add `TIKTOK_CLIENT_KEY`,
`TIKTOK_CLIENT_SECRET` and `TIKTOK_REFRESH_TOKEN` in Railway.

### Product videos

Etsy listing videos are fetched with `ETSY_API_KEY` / `ETSY_SHARED_SECRET`.
To use your own footage for a product, add it as `videos/own/<listing_id>.mp4`
(the number in the Etsy listing URL) and commit it.

### Moon Penguin videos

Short videos of the shop's low-poly penguin mascot talking about one product
from its night workshop (the product photo sits on an easel next to it), with
camera cuts and word-by-word captions. They're rendered in Blender on the Mac,
because Railway has no graphics card:

```bash
node studio/penguin.js              # one video, for a listing that has none yet
node studio/penguin.js --count 3    # three
node studio/penguin.js --listing 1234567890
node studio/penguin.js --fast       # 720p preview, much quicker
```

Each video is saved as `videos/penguin/<listing_id>.mp4` with a `.json` next
to it (listing, script). Commit and push them; the poster then gives one
posting slot about once a day to the next video in the queue (oldest first),
as an extra post, so the listing's own reel still goes out. Needs Blender
(`BLENDER_PATH` if it isn't in /Applications), `ANTHROPIC_API_KEY` and
`ELEVENLABS_API_KEY` (the `sk_` key) in `.env`. A 25-second video takes about
30 minutes to render. `--mac-voice` uses the Mac's voice for test renders;
those are never posted. On Railway, `PENGUIN_MIN_HOURS` (default 20) sets the
gap between penguin posts and `POST_PENGUIN=false` turns them off. The scene
itself is built by `blender/penguin_scene.py`.

**Weekly batch:** `studio/weekly.sh` renders 7 videos (one a day) and pushes
them to GitHub's main on its own, from a clean checkout in
`tmp/penguin_publish`, so uncommitted work in your folder is never touched.
launchd runs it every Sunday at 10am (or as soon as the Mac wakes after that; a calendar reminder says to open the laptop and leave it open for ~3 hours):

```bash
cp studio/com.moonpenguin.penguin-weekly.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.moonpenguin.penguin-weekly.plist
```

`bash studio/weekly.sh --check` tests GitHub access without pushing. Results
go to `tmp/penguin_weekly.log` and a Mac notification. To stop it:
`launchctl bootout gui/$(id -u)/com.moonpenguin.penguin-weekly`.

Posts run at **10:00 AM, 2:00 PM, and 6:00 PM EST**, max 3 per day.

---

## Setup

### 1. Clone the repo and install dependencies

```bash
git clone https://github.com/benklein0/MoonPenguinPoster
cd MoonPenguinPoster
npm install
```

### 2. Install ffmpeg (required for video creation)

**Mac:**
```bash
brew install ffmpeg
```

**Ubuntu/Railway:** handled automatically via nixpacks

### 3. Create your .env file

```bash
cp .env.example .env
```

Fill in:
- `IG_ACCESS_TOKEN` — from Meta Graph API Explorer (MoonpenguinPoster app)
- `IG_USER_ID` — `34036060519375159`
- `ANTHROPIC_API_KEY` — from console.anthropic.com

### 4. Test locally

```bash
# Test full pipeline but skip posting
SKIP_POST=true npm test

# Test full pipeline including posting
npm test
```

### 5. Deploy to Railway

1. Go to [railway.app](https://railway.app) and create a new project
2. Connect your GitHub repo (`benklein0/MoonPenguinPoster`)
3. Add environment variables in Railway dashboard (same as .env)
4. Deploy — Railway will auto-install ffmpeg and start the cron scheduler

---

## Token renewal

The Instagram access token expires every ~60 days. When it does:
1. Go to [developers.facebook.com/tools/explorer](https://developers.facebook.com/tools/explorer)
2. Generate a new token for MoonpenguinPoster
3. Update `IG_ACCESS_TOKEN` in Railway environment variables

---

## Music tracks

Numbered tracks (`1.mp3`, `2.mp3`...) in the repo root are randomly selected for each Reel.
`node scripts/make-music.js` makes a set with ElevenLabs Music (licensed for
business use on a paid plan, so TikTok and Instagram can use the video's own
audio); listen in `tmp/music_new/`, then `--install` replaces the tracks.

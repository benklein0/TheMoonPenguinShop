#!/bin/bash
# studio/weekly.sh
# Weekly Moon Penguin batch, run by launchd (studio/com.moonpenguin.penguin-weekly.plist):
# renders PENGUIN_WEEKLY_COUNT videos (default 7, one a day) and pushes them
# to GitHub's main, where Railway picks them up.
#
# It works in its own clean checkout of origin/main (tmp/penguin_publish), so
# your working folder, with whatever you have uncommitted, is never touched.
# Only videos/penguin/ is committed.
#
#   bash studio/weekly.sh           render and push
#   bash studio/weekly.sh --check   only check that fetching and pushing work (pushes nothing)
#
# Log: tmp/penguin_weekly.log. A Mac notification says how it went.

set -u
ROOT="/Users/benklein/MoonPenguinPoster"
WT="$ROOT/tmp/penguin_publish"
LOG="$ROOT/tmp/penguin_weekly.log"
COUNT="${PENGUIN_WEEKLY_COUNT:-7}"
export PATH="/Users/benklein/.nvm/versions/node/v22.22.0/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p "$ROOT/tmp"
exec >>"$LOG" 2>&1
echo
echo "=== $(date) weekly penguin run ${1:-} ==="

# Phone push via ntfy (https://ntfy.sh): subscribe to NTFY_TOPIC from .env in the ntfy app.
NTFY_TOPIC=$(grep -E '^NTFY_TOPIC=' "$ROOT/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'"'"' \r')
notify() {
  /usr/bin/osascript -e "display notification \"$1\" with title \"Moon Penguin\"" >/dev/null 2>&1 || true
  if [ -n "$NTFY_TOPIC" ]; then
    curl -s -m 20 -H "Title: Moon Penguin" -H "Tags: penguin" --data-binary "$1" "https://ntfy.sh/$NTFY_TOPIC" >/dev/null 2>&1 || true
  fi
}
fail() {
  echo "FAILED: $1"
  notify "Weekly penguin videos failed: $1 (see tmp/penguin_weekly.log)"
  exit 1
}

cd "$ROOT" || fail "project folder missing"
# Retry: another git process (e.g. an editor or the main checkout) can hold the ref lock briefly.
fetch() { for i in 1 2 3 4 5; do git fetch -q origin && return 0; echo "fetch failed, retry $i"; sleep 20; done; return 1; }
fetch || fail "git fetch"

# Fresh clean checkout of origin/main, detached so no local branch is involved.
if [ -d "$WT/.git" ] || [ -f "$WT/.git" ]; then
  git -C "$WT" reset -q --hard && git -C "$WT" clean -qfd && git -C "$WT" checkout -q --detach origin/main || fail "resetting the publish checkout"
else
  git worktree prune
  git worktree add -q --detach "$WT" origin/main || fail "creating the publish checkout"
fi

if [ "${1:-}" = "--check" ]; then
  git -C "$WT" push --dry-run origin HEAD:main || fail "push check"
  echo "check OK"
  notify "Weekly penguin check OK: GitHub fetch and push work"
  exit 0
fi

mkdir -p "$WT/videos/penguin"
before=$(ls "$WT/videos/penguin" 2>/dev/null | grep -c '\.mp4$')
# caffeinate keeps the Mac awake for the ~3 hour render
PENGUIN_QUEUE_DIR="$WT/videos/penguin" /usr/bin/caffeinate -i node "$ROOT/studio/penguin.js" --count "$COUNT"
after=$(ls "$WT/videos/penguin" | grep -c '\.mp4$')
made=$((after - before))
echo "rendered $made new video(s)"
[ "$made" -gt 0 ] || fail "no videos were rendered"

cd "$WT" || fail "publish checkout missing"
git add videos/penguin || fail "git add"
git -c user.name="$(git -C "$ROOT" config user.name)" -c user.email="$(git -C "$ROOT" config user.email)" \
  commit -q -m "Add $made Moon Penguin video(s) to the posting queue" || fail "git commit"

# The shop catalog job also pushes to main, so rebase onto it and retry if it moved.
for attempt in 1 2 3; do
  if git push -q origin HEAD:main; then
    echo "pushed $(git rev-parse --short HEAD)"
    notify "$made new penguin video(s) pushed to the posting queue"
    exit 0
  fi
  echo "push rejected (attempt $attempt), rebasing on origin/main"
  fetch && git rebase -q origin/main || fail "rebase"
done
fail "push"

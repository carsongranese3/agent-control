#!/bin/zsh
# Stop-hook helper: after a Claude turn, rebuild Agent Control if the code changed,
# wait until the running app is quit, then install it to /Applications.
# Detaches itself so the hook returns immediately. Log: <repo>/release/install-on-quit.log
set -u
REPO=${0:A:h:h}
STATE=$REPO/release
APP_NAME="Agent Control.app"
mkdir -p "$STATE"

if [[ "${1:-}" != "--run" ]]; then
  nohup "$0" --run >>"$STATE/install-on-quit.log" 2>&1 &
  exit 0
fi

cd "$REPO" || exit 1
# A newer turn supersedes a runner still building or waiting.
if [[ -f $STATE/install-on-quit.pid ]]; then
  old=$(<"$STATE/install-on-quit.pid")
  kill "$old" 2>/dev/null && pkill -P "$old" 2>/dev/null
fi
echo $$ >"$STATE/install-on-quit.pid"
trap 'rm -f "$STATE/install-on-quit.pid"' EXIT

# Fingerprint of the working tree; skip turns that changed nothing since the last install.
stamp=$( { git rev-parse HEAD; git diff HEAD; git ls-files --others --exclude-standard | xargs -I{} shasum "{}"; } | shasum | cut -c1-40)
[[ -f $STATE/installed.stamp && $(<"$STATE/installed.stamp") == "$stamp" ]] && exit 0

echo "$(date '+%F %T') building $stamp"
export PATH=~/.nvm/versions/node/v24.16.0/bin:$PATH
npm run dist || { echo "$(date '+%F %T') build failed"; osascript -e 'display notification "Build failed, see release/install-on-quit.log" with title "Agent Control update"'; exit 1; }

echo "$(date '+%F %T') built; waiting for the app to quit"
while pgrep -f "/Applications/$APP_NAME/Contents/MacOS/" >/dev/null; do sleep 5; done

rm -rf "/Applications/$APP_NAME" && ditto "$STATE/mac-arm64/$APP_NAME" "/Applications/$APP_NAME" || { echo "$(date '+%F %T') install failed"; exit 1; }
echo "$stamp" >"$STATE/installed.stamp"
echo "$(date '+%F %T') installed"
osascript -e 'display notification "Installed the new build in /Applications" with title "Agent Control update"'

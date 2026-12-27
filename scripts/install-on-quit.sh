#!/bin/zsh
# Stop-hook helper: after a Claude turn, rebuild Agent Control if the code changed,
# wait until the running app is quit, then install it to /Applications.
# Detaches itself so the hook returns immediately. Log: <repo>/release/install-on-quit.log
set -u
REPO=${0:A:h:h}
STATE=$REPO/release
APP_NAME="Agent Control.app"
mkdir -p "$STATE"

# A dialog, not a notification: macOS silently drops osascript's notifications until Script Editor is allowed to send them.
popup() { # message, buttons (the last is the default); prints the button pressed, nothing after 10 minutes
  osascript -e 'on run a' -e 'activate' -e 'set b to rest of a' \
    -e 'button returned of (display dialog (item 1 of a) with title "Agent Control" buttons b default button (count of b) giving up after 600)' -e 'end run' "$@"
}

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
npm run dist || { echo "$(date '+%F %T') build failed"; popup "The new version failed to build. See release/install-on-quit.log" OK; exit 1; }

echo "$(date '+%F %T') built; waiting for the app to quit"
while pgrep -f "/Applications/$APP_NAME/Contents/MacOS/" >/dev/null; do sleep 5; done

rm -rf "/Applications/$APP_NAME" && ditto "$STATE/mac-arm64/$APP_NAME" "/Applications/$APP_NAME" || { echo "$(date '+%F %T') install failed"; popup "The new version failed to install. See release/install-on-quit.log" OK; exit 1; }
echo "$stamp" >"$STATE/installed.stamp"
echo "$(date '+%F %T') installed"
[[ $(popup "The new version is installed." Later Open) == Open ]] && open "/Applications/$APP_NAME"
exit 0

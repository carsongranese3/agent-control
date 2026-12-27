#!/bin/zsh
# Stop-hook helper: after a Claude turn, rebuild Agent Control if anything that goes into it changed, keep the last finished
# build in release/ready, and install that to /Applications as soon as the app is quit, even while a newer one is building.
# Two detached processes: --build (a newer turn cancels it) and --wait (one at a time, never cancelled).
# Log: <repo>/release/install-on-quit.log
set -u
zmodload zsh/system
REPO=${0:A:h:h}
STATE=$REPO/release
APP_NAME="Agent Control.app"
APPS=${AC_INSTALL_DIR:-/Applications} # changed only by tests/install-on-quit.sh
READY=$STATE/ready
PIDFILE=$STATE/install-on-quit.pid
mkdir -p "$READY"

log() { echo "$(date '+%F %T') $*" }
# A dialog, not a notification: macOS silently drops osascript's notifications until Script Editor is allowed to send them.
popup() { # message, buttons (the last is the default); prints the button pressed, nothing after 10 minutes
  osascript -e 'on run a' -e 'activate' -e 'set b to rest of a' \
    -e 'button returned of (display dialog (item 1 of a) with title "Agent Control" buttons b default button (count of b) giving up after 600)' -e 'end run' "$@"
}
# setsid: its own process group, so a build can be stopped whole, and quitting the app (this chat's terminal) can't hang it up.
detach() { nohup perl -MPOSIX -e 'setsid(); exec @ARGV' "$REPO/scripts/install-on-quit.sh" "$1" </dev/null >>"$STATE/install-on-quit.log" 2>&1 & }
# Locks are fcntl locks: held by one process, not by its children, and gone when it dies.
lock() { : >>"$STATE/$2.lock"; zsystem flock -t "$3" -f "$1" "$STATE/$2.lock" 2>/dev/null }
stamp_of() { [[ -f $1 ]] && print -r -- "$(<"$1")" }
# Contents of what the packaged app is made from; docs, tests and commits don't count.
fingerprint() {
  git ls-files -coz --exclude-standard -- src resources build package.json package-lock.json electron-builder.yml 'electron.vite.config.*' 'tsconfig*.json' |
    xargs -0 shasum 2>/dev/null | sort -u | shasum | cut -c1-40
}
# pgrep: 1 = no match; anything else (an error too) counts as running, so a live app is never replaced.
app_running() { pgrep -f "$APPS/$APP_NAME/Contents/MacOS/" >/dev/null; (( $? != 1 )) }

stop_build() { # the recorded build and everything it started, and wait until it is all gone
  local old=$(stamp_of "$PIDFILE") i
  [[ $old == <2-> && $(ps -o command= -p "$old") == *install-on-quit.sh* ]] || return 0
  kill -TERM -- "-$old" 2>/dev/null || kill "$old" 2>/dev/null
  for i in {1..100}; do kill -0 -- "-$old" 2>/dev/null || return 0; sleep 0.1; done
  kill -KILL -- "-$old" 2>/dev/null
}

build() {
  local fd rfd stamp=$(fingerprint)
  until lock fd build 0; do
    [[ $(stamp_of "$STATE/build.stamp") == "$stamp" ]] && exit 0 # already building exactly this
    stop_build
    sleep 0.2
  done
  echo $$ >"$PIDFILE"
  if [[ $(stamp_of "$READY/stamp") == "$stamp" ]]; then detach --wait; exit 0; fi
  echo "$stamp" >"$STATE/build.stamp"

  log "building $stamp"
  export PATH=~/.nvm/versions/node/v24.16.0/bin:$PATH
  if ! npm run dist || ! codesign --verify --deep "$STATE/mac-arm64/$APP_NAME"; then
    log "build failed"
    popup "The new version failed to build. See release/install-on-quit.log" OK
    exit 1
  fi
  [[ $(fingerprint) == "$stamp" ]] || stamp=$stamp-changed # edited while building: the next turn builds again

  trap '' TERM # not stopped halfway through the swap
  lock rfd ready 60 || { log "build failed: release/ready is busy"; exit 1; }
  rm -rf "$READY/$APP_NAME" "$READY/stamp"
  mv "$STATE/mac-arm64/$APP_NAME" "$READY/$APP_NAME" && echo "$stamp" >"$READY/stamp" || { log "build failed: could not keep it"; exit 1; }
  zsystem flock -u $rfd
  log "built $stamp; installs once the app is quit"
  detach --wait
}

# Copies in full beside the installed app, then swaps by renaming, so there is never half an app. 2 = the app was opened again.
install_ready() {
  local new="$APPS/.$APP_NAME.new" old="$APPS/.$APP_NAME.old" rfd ok
  lock rfd ready 60 || return 1
  INSTALLING=$(stamp_of "$READY/stamp")
  rm -rf "$new" "$old" && ditto "$READY/$APP_NAME" "$new"; ok=$?
  zsystem flock -u $rfd
  (( ok == 0 )) || { rm -rf "$new"; return 1; }
  app_running && { rm -rf "$new"; return 2; }
  if [[ -e $APPS/$APP_NAME ]]; then mv "$APPS/$APP_NAME" "$old" || { rm -rf "$new"; return 1; }; fi
  mv "$new" "$APPS/$APP_NAME" || { [[ -e $old ]] && mv "$old" "$APPS/$APP_NAME"; return 1; }
  rm -rf "$old"
  echo "$INSTALLING" >"$STATE/installed.stamp"
}

wait_and_install() {
  local fd
  lock fd wait 10 || exit 0 # another one is waiting; it takes whatever is in release/ready when the app quits
  while [[ -f $READY/stamp && $(stamp_of "$READY/stamp") != "$(stamp_of "$STATE/installed.stamp")" ]]; do
    while app_running; do sleep 1; done
    install_ready
    case $? in
      0) log "installed $INSTALLING"
         ( [[ $(popup "The new version is installed." Later Open) == Open ]] && open "$APPS/$APP_NAME" ) & ;;
      2) ;;
      *) log "install failed"; popup "The new version failed to install. See release/install-on-quit.log" OK; exit 1 ;;
    esac
  done
}

cd "$REPO" || exit 1
case "${1:-}" in
  --build) build ;;
  --wait) wait_and_install ;;
  *) detach --build ;;
esac
exit 0

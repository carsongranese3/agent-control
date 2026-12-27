#!/bin/zsh
# Checks scripts/install-on-quit.sh in a throwaway project: fake build, fake app, fake /Applications, no dialogs.
# Run: zsh tests/install-on-quit.sh   (outside Claude Code's sandbox: it needs ps and pgrep)
set -u
SCRIPT=${1:-${0:A:h:h}/scripts/install-on-quit.sh}
grep -q '^APPS=${AC_INSTALL_DIR:-/Applications}' "$SCRIPT" || { echo "refusing: this script would write to the real /Applications"; exit 1; }
T=$(mktemp -d "${TMPDIR:-/tmp}/ac-install.XXXXXX"); T=${T:A}
export AC_INSTALL_DIR=$T/Applications
A="$AC_INSTALL_DIR/Agent Control.app"; L=$T/repo/release/install-on-quit.log
mkdir -p $T/bin $T/repo/{src,docs,scripts} "$A/Contents/MacOS"
cp "$SCRIPT" $T/repo/scripts/install-on-quit.sh
for c in osascript open codesign; do print '#!/bin/sh\nexit 0' >$T/bin/$c; done; chmod +x $T/bin/*
export PATH=$T/bin:$PATH
cat >$T/repo/dist.sh <<'X'
#!/bin/sh
v=$(cat src/v); echo "start $v" >>../builds
sleep $(cat ../secs)
[ "$v" = bad ] && exit 1
mkdir -p "release/mac-arm64/Agent Control.app/Contents/MacOS"; echo "$v" >"release/mac-arm64/Agent Control.app/v"
echo "end $v" >>../builds
X
print '{"name":"x","version":"1.0.0","scripts":{"dist":"sh dist.sh"}}' >$T/repo/package.json
print 'release\ndist.sh' >$T/repo/.gitignore
cd $T/repo && git init -q; echo old >"$A/v"; echo 1 >../secs; touch ../builds
fails=0
ok() { if eval "$2"; then echo "  ok    $1"; else echo "  FAIL  $1"; fails=$((fails+1)); fi }
until_ok() { local i; for i in {1..150}; do eval "$1" && return 0; sleep 0.1; done; return 1 }
turn() { scripts/install-on-quit.sh }            # what the Stop hook runs
ready() { [[ -f release/ready/stamp && $(<"release/ready/Agent Control.app/v") == $1 ]] }
has() { [[ $(<"$A/v") == $1 ]] }
start_app() { mkdir -p "$A/Contents/MacOS"; print '#!/bin/sh\nwhile :; do sleep 0.2; done' >"$A/Contents/MacOS/app"; chmod +x "$A/Contents/MacOS/app"; "$A/Contents/MacOS/app" & APP=$!; disown }
quit_app() { kill $APP || { echo "  FAIL  the fake app was not running"; fails=$((fails+1)); } }
count() { grep -c "^$1\$" ../builds }

start_app
echo v1 >src/v; turn; ok "builds and keeps it ready" 'until_ok "ready v1"'
sleep 1.5; ok "not installed while the app runs" 'has old'
turn; echo doc >docs/a; git add -A; git -c user.name=t -c user.email=t@t commit -qm x; turn; sleep 1.5
ok "same code, docs or a commit: no new build" '[[ $(count "start v1") == 1 ]]'
echo 6 >../secs; echo v2 >src/v; turn; until_ok '[[ $(count "start v2") == 1 ]]'
turn; sleep 1; ok "a turn during the build of the same code leaves it going" '[[ $(count "start v2") == 1 ]]'
s=$SECONDS; quit_app
ok "quit during a build: the last finished one installs" 'until_ok "has v1"'; ok "  within 4 seconds" '(( SECONDS - s <= 4 ))'
ok "  while the newer one was still building" '[[ $(count "end v2") == 0 ]]'
ok "app still closed: the newer one installs when it is done" 'until_ok "has v2"'
start_app
echo 4 >../secs; echo v3 >src/v; turn; until_ok '[[ $(count "start v3") == 1 ]]'
echo 1 >../secs; echo v4 >src/v; turn; ok "new code cancels a build and builds the new one" 'until_ok "ready v4"'
sleep 4; ok "  and the cancelled build really stopped" '[[ $(count "end v3") == 0 ]]'
echo bad >src/v; turn; until_ok 'grep -q "build failed" release/install-on-quit.log'
ok "a failed build keeps the ready one" 'ready v4'
for i in 5 6 7; do echo v$i >src/v; turn & done; wait; ok "turns ending together: the latest code wins" 'until_ok "ready v7"'
quit_app; ok "  and installs" 'until_ok "has v7"'
sleep 1; ok "nothing left over" '[[ -z $(ls -A $AC_INSTALL_DIR | grep "^\.") ]] && ! pgrep -f "$T/repo/scripts" >/dev/null'
start_app; echo v8 >src/v; turn; until_ok 'ready v8'
print '#!/bin/sh\nexit 1' >$T/bin/ditto; chmod +x $T/bin/ditto; sleep .5; pkill -f "$T/repo/scripts/install-on-quit.sh --wait"; turn; sleep 1; quit_app
until_ok 'grep -q "install failed" release/install-on-quit.log'; ok "a failed copy leaves the installed app whole" 'has v7 && [[ -x "$A/Contents/MacOS/app" ]]'
pkill -f "$T/" ; if (( fails )); then echo "$fails failed; kept $T"; tail -30 $L; exit 1; fi
rm -rf "$T"; echo "all passed"

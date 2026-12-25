#!/bin/sh
# Carol Route: updates the carol-route container on the church host to the newest commit that passed
# all tests on GitHub (branch "release"). Run by root's cron every minute. Only goes out, nothing comes in.
# This file, the Dockerfile and docker-compose.yml are installed by hand and never updated from the repo.
# Nothing from the repo runs on the host: its files are only used inside the image build.
#
#   update.sh                  what cron runs
#   update.sh now              the same right away: ignores the pause file, a caroling run and earlier failures
#   update.sh try <branch>     the same with another branch of the repo, for a test
#   update.sh rollback <sha>   back to an image that is still here; the commit running now is not taken again
#
# Files in ./update: pause (make it to stop updates), failed (commits never tried again), log.
set -u
umask 077
PATH="$PATH:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
export PATH GIT_TERMINAL_PROMPT=0
unset COMMIT PAGES 2>/dev/null

REPO=https://github.com/David-Bratkov/caroling-route-planner.git
NAME=carol-route
TEST=carol-route-check
TEST_PORT=18091
KEEP=3
NEED_KB=${NEED_KB:-2000000} # free disk space before a build
TRIES=3                     # builds of one commit before it counts as failed
RETRY=${RETRY:-300}         # seconds between them (GitHub or the network can be down for a moment)
WAIT=${WAIT:-2}             # seconds between two looks at a starting container
NODE_USER=1000

cd "$(dirname "$0")" || exit 1
U=$PWD/update
mkdir -p "$U" || exit 1

MODE=${1:-cron}
exec 9>"$U/lock" # the lock ends with this process
if [ "$MODE" = cron ]; then flock -n 9 || exit 0; else flock 9; fi
# Without the lock in the child: Alpine's timeout leaves a helper behind for a second.
limit() { timeout "$@" 9>&-; }

# The same message again (every minute) is written once.
log() {
  [ "$(tail -n 1 "$U/log" 2>/dev/null | cut -d' ' -f2-)" = "$*" ] && return
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >> "$U/log"
  if [ "$(wc -l < "$U/log")" -gt 300 ]; then tail -n 200 "$U/log" > "$U/log.new" && mv "$U/log.new" "$U/log"; fi
  [ "$MODE" = cron ] || echo "$*"
}
stop() { log "$*"; exit 1; }
is_sha() { [ "${#1}" -eq 40 ] && case $1 in *[!0-9a-f]*) false ;; esac; }
short() { echo "$1" | cut -c1-10; }
has_failed() { grep -qx "$1" "$U/failed" 2>/dev/null; }
mark_failed() { has_failed "$1" || echo "$1" >> "$U/failed"; }
has_image() { docker image inspect "$NAME:$1" >/dev/null 2>&1; }

env_commit() { sed -n 's/^COMMIT=//p' .env 2>/dev/null | tail -n 1; }
set_env() {
  { grep -v '^COMMIT=' .env; echo "COMMIT=$1"; } > .env.new && mv .env.new .env
}
running_commit() {
  docker inspect -f '{{.State.Status}} {{.Config.Image}}' "$NAME" 2>/dev/null | sed -n "s/^[a-z]* $NAME://p" | head -n 1
}

# HTTP status of a page
code() { limit 10 wget -S -O /dev/null "$1" 2>&1 | sed -n 's/.*HTTP\/1\.[01] \([0-9][0-9][0-9]\).*/\1/p' | head -n 1; }
# Healthy, and the commit we expect? (Versions before 2026-12-25 do not say their commit.)
healthy() {
  answer=$(limit 10 wget -q -O - "$1/live/health" 2>/dev/null)
  case $answer in '{"ok":true}'|'{"ok":true,"commit":"'"$2"'"}') ;; *) false ;; esac
}
# Does this commit work at this address? pages: on or off
works() {
  n=0
  until healthy "$1" "$3"; do
    n=$((n + 1)); [ "$n" -lt 20 ] || { why="no health"; return 1; }
    sleep "$WAIT"
  done
  for p in / /display.html /go.html /lead.html /signup.html /js/app.js; do
    [ "$2" = on ] || break
    [ "$(code "$1$p")" = 200 ] || { why="$p does not open"; return 1; }
  done
  for p in /CLAUDE.md /.git/config /.env /serve.py /server.mjs /site.json /public-key.pem /data/ /live/server.mjs /n8n/carol-leader.js; do
    [ "$(code "$1$p")" = 404 ] || { why="$p is not 404"; return 1; }
  done
  sleep "$WAIT"; sleep "$WAIT" # still there a moment later
  healthy "$1" "$3" || { why="health went away"; return 1; }
}

remove_test() { docker rm -f -v "$TEST" >/dev/null 2>&1; }
# The new image on its own: loopback only, throwaway state, no access to the real one.
# No memory or process limit: docker-01 cannot apply one and would refuse to start it.
test_image() {
  remove_test
  why="does not start"
  docker run -d --name "$TEST" --init --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs "/state:uid=$NODE_USER,mode=700" -e PAGES=on \
    -p "127.0.0.1:$TEST_PORT:8091" "$NAME:$1" >/dev/null 2>&1 && works "http://127.0.0.1:$TEST_PORT" on "$1"
  r=$?
  remove_test
  return $r
}

# Start this commit's image as the real container and check it.
start() {
  set_env "$1" || { why="cannot write .env"; return 1; }
  why="does not start"
  limit 180 docker compose up -d --no-build "$NAME" >/dev/null 2>&1 || return 1
  [ "$(running_commit)" = "$1" ] || return 1
  at=$(docker port "$NAME" 8091/tcp 2>/dev/null | head -n 1)
  [ -n "$at" ] || return 1
  pages=$(sed -n 's/^PAGES=//p' .env | tail -n 1)
  works "http://$at" "${pages:-on}" "$1"
}

# From old to new, and back if new does not work. The file "swap" lets the next call finish this after a crash.
swap() {
  old=$1 new=$2
  echo "$old $new" > "$U/swap"
  if ! has_failed "$new" && start "$new"; then
    rm -f "$U/swap"
    log "running $(short "$new")"
    clean "$new" "$old"
    return 0
  fi
  has_failed "$new" || log "FAILED $(short "$new") after the swap: $why. Going back to $(short "$old")"
  mark_failed "$new"
  if start "$old"; then rm -f "$U/swap"; log "back on $(short "$old")"
  else log "PROBLEM: $(short "$old") does not work either ($why). Trying again every minute"; fi
  return 1
}

# Keep 3 images: the running one, the one before, and the newest other. Only exact tags of our own name.
clean() {
  others=$((KEEP - 2)); [ "$1" = "$2" ] && others=$((KEEP - 1))
  docker image ls "$NAME" --format '{{.Tag}}' 2>/dev/null | while read -r tag; do
    is_sha "$tag" || continue
    [ "$tag" = "$1" ] || [ "$tag" = "$2" ] && continue
    if [ "$others" -gt 0 ] && ! has_failed "$tag"; then others=$((others - 1)); continue; fi
    docker image rm "$NAME:$tag" >/dev/null 2>&1
  done
}

# Only a clear "no" from inside the container counts. No answer, or an older version: wait.
no_run() { [ "$(limit 10 docker exec "$NAME" wget -q -O - http://127.0.0.1:8091/live/run 2>/dev/null)" = no ]; }

BRANCH=release
case $MODE in
  cron) [ ! -e "$U/pause" ] || exit 0 ;;
  now) ;;
  try) BRANCH=${2:-}; case $BRANCH in ''|-*|*[!A-Za-z0-9._-]*) stop "which branch?" ;; esac ;;
  rollback) is_sha "${2:-}" || stop "rollback needs the full 40 character commit" ;;
  *) stop "unknown command" ;;
esac

if [ -f "$U/swap" ]; then
  read -r old new < "$U/swap"
  if is_sha "${old:-}" && is_sha "${new:-}"; then log "finishing an interrupted update"; swap "$old" "$new"; exit; fi
  rm -f "$U/swap"
fi

have=$(running_commit)
[ -n "$have" ] || stop "the container is not there; not touching anything"
is_sha "$have" || stop "the running image has no full commit as its tag"
[ "$have" = "$(env_commit)" ] || stop ".env and the running container name different commits; run: docker compose up -d"

if [ "$MODE" = rollback ]; then
  [ "$2" != "$have" ] || stop "that one is running already"
  has_image "$2" || stop "that image is not here any more"
  if [ -f "$U/failed" ]; then grep -vx "$2" "$U/failed" > "$U/failed.new"; mv "$U/failed.new" "$U/failed"; fi
  log "rollback by hand to $(short "$2")"
  mark_failed "$have"
  swap "$have" "$2"
  exit
fi

want=$(limit 30 git ls-remote "$REPO" "refs/heads/$BRANCH" 2>/dev/null | sed -n "s|^\([0-9a-f]*\)[[:space:]]refs/heads/$BRANCH\$|\1|p")
[ -n "$want" ] || stop "GitHub does not answer, or there is no branch $BRANCH"
is_sha "$want" || stop "GitHub sent something that is not a commit"
[ "$want" != "$have" ] || exit 0
if has_failed "$want"; then
  [ "$MODE" = now ] || exit 0
  grep -vx "$want" "$U/failed" > "$U/failed.new"; mv "$U/failed.new" "$U/failed"
fi

# Only forward: the new commit must come after the running one. Only the list of commits is fetched, no files.
G=$U/commits.git
if [ ! -d "$G" ]; then
  git init -q --bare "$G" && git -C "$G" config gc.auto 0 && git -C "$G" remote add origin "$REPO" || { rm -rf "$G"; stop "git does not work"; }
fi
limit 60 git -C "$G" fetch -q --no-tags --filter=tree:0 origin "+refs/heads/$BRANCH:refs/heads/$BRANCH" 2>/dev/null || stop "GitHub does not answer"
[ "$(git -C "$G" rev-parse "refs/heads/$BRANCH" 2>/dev/null)" = "$want" ] || exit 0 # moved this second: next minute
git -C "$G" merge-base --is-ancestor "$have" "$want" 2>/dev/null || stop "refused $(short "$want"): it does not come after $(short "$have")"

[ "$MODE" = now ] || no_run || stop "$(short "$want") waits: a caroling run is on, or the service cannot tell"

if ! has_image "$want"; then
  n=0 last=0 tried=
  [ ! -f "$U/tries" ] || read -r tried n last < "$U/tries"
  [ "$tried" = "$want" ] || { n=0; last=0; }
  now=$(date +%s)
  [ "$MODE" != cron ] || [ "$((now - last))" -ge "$RETRY" ] || exit 0
  free=$(df -Pk "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null)" 2>/dev/null | awk 'NR==2 {print $4}')
  [ "${free:-0}" -ge "$NEED_KB" ] || stop "$(short "$want") waits: not enough free disk space"
  log "building $(short "$want")"
  if ! limit 900 env COMMIT="$want" docker compose build "$NAME" > "$U/build.log" 2>&1; then
    n=$((n + 1))
    if [ "$n" -lt "$TRIES" ]; then
      echo "$want $n $(date +%s)" > "$U/tries"
      stop "the build of $(short "$want") did not work ($n of $TRIES). Trying again in $((RETRY / 60)) minutes"
    fi
    rm -f "$U/tries"
    mark_failed "$want"
    stop "FAILED $(short "$want"): the build, $TRIES times. See update/build.log. Still on $(short "$have")"
  fi
  rm -f "$U/tries"
fi

if ! test_image "$want"; then
  mark_failed "$want"
  docker image rm "$NAME:$want" >/dev/null 2>&1
  stop "FAILED $(short "$want") in the test container: $why. Still on $(short "$have")"
fi

[ "$MODE" = now ] || no_run || stop "$(short "$want") waits: a caroling run is on, or the service cannot tell"
swap "$have" "$want"

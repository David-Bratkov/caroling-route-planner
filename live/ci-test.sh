#!/bin/sh
# Runs on GitHub only (.github/workflows/release.yml), with real Docker and the files as they are on
# the church host: build, start, check, then update.sh with a good and an unhealthy version.
# Usage: ci-test.sh <commit> <the commit before it>
set -eux
SHA=$1 BEFORE=$2 LIVE=$(cd "$(dirname "$0")" && pwd)
H=$(mktemp -d)
cp "$LIVE/Dockerfile" "$LIVE/docker-compose.yml" "$LIVE/update.sh" "$H/"
cd "$H"
sudo ip addr add 10.10.10.21/32 dev lo # the address in docker-compose.yml
printf 'COMMIT=%s\nPAGES=on\n' "$SHA" > .env
docker compose up -d --build
for i in $(seq 1 45); do
  s=$(docker inspect -f '{{.State.Health.Status}}' carol-route); [ "$s" = healthy ] && break; sleep 2
done
[ "$s" = healthy ]
[ "$(curl -fsS http://10.10.10.21:8091/live/health)" = "{\"ok\":true,\"commit\":\"$SHA\"}" ]
[ "$(docker exec carol-route wget -q -O - http://127.0.0.1:8091/live/run)" = no ]
[ "$(curl -s -o /dev/null -w '%{http_code}' http://10.10.10.21:8091/live/run)" = 404 ] # not for the network
curl -fsS http://10.10.10.21:8091/ | grep -q '<title>'
[ "$(curl -s -o /dev/null -w '%{http_code}' http://10.10.10.21:8091/CLAUDE.md)" = 404 ]
docker compose down

# update.sh: this commit's image also plays the one before. GitHub is a local copy of the repo.
docker tag "carol-route:$SHA" "carol-route:$BEFORE"
docker image rm "carol-route:$SHA"
printf 'COMMIT=%s\nPAGES=on\n' "$BEFORE" > .env
docker compose up -d --no-build
git clone -q --bare "$LIVE/.." "$H/repo.git"
git -C "$H/repo.git" update-ref refs/heads/release "$SHA"
git config --global "url.$H/repo.git.insteadOf" https://github.com/David-Bratkov/caroling-route-planner.git
running() { docker inspect -f '{{.Config.Image}} {{.State.Status}}' carol-route; }
sleep 3
./update.sh || { cat update/log update/build.log; exit 1; }
[ "$(running)" = "carol-route:$SHA running" ]

next() { # a commit after $1, released
  c=$(git -C "$H/repo.git" -c user.name=ci -c user.email=ci@example.org commit-tree -p "$1" -m "$2" "$SHA^{tree}")
  git -C "$H/repo.git" update-ref refs/heads/release "$c"
  echo "$c"
}
# A version that does not work at all: refused in the test container, the real one is never touched.
WRONG=$(next "$SHA" wrong)
since=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' carol-route)
docker tag "carol-route:$SHA" "carol-route:$WRONG" # says it is another commit
if ./update.sh; then exit 1; fi
grep -q "FAILED $(echo "$WRONG" | cut -c1-10) in the test container" update/log
[ "$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' carol-route)" = "$since" ]
if docker image inspect "carol-route:$WRONG" >/dev/null 2>&1; then exit 1; fi

# A version that is fine on its own and fails where the real one runs (only there HOME_URL is set).
BAD=$(next "$SHA" bad)
printf 'FROM carol-route:%s\nUSER root\nRUN echo %s > commit\nUSER node\nCMD ["sh", "-c", "[ -z \\"$HOME_URL\\" ] && exec node server.mjs; sleep 1000"]\n' "$SHA" "$BAD" | docker build -t "carol-route:$BAD" -
if ./update.sh; then exit 1; fi
cat update/log
grep -q "FAILED $(echo "$BAD" | cut -c1-10) after the swap" update/log
grep -q "back on $(echo "$SHA" | cut -c1-10)" update/log
[ "$(running)" = "carol-route:$SHA running" ]
curl -fsS http://10.10.10.21:8091/live/health
[ -z "$(docker ps -aq -f name=carol-route-check)" ]

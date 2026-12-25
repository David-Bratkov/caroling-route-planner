# Carol Route (caroling route planner)

Owner: David. He talks from the Claude phone app, often by voice. Short plain replies, no em dashes, no text between tool calls. Only bring him big decisions.

- Static site, plain ES modules, no build step. Tests: `node --test test/*.test.mjs`.
- Public: GitHub Pages from `main` (https://david-bratkov.github.io/caroling-route-planner/). Pushing to main deploys.
- Self-hosted copy: `python3 serve.py 8797` (127.0.0.1 only) behind https://server.tailc426bf.ts.net:8946. serve.py adds /api/resolve (map short links), /api/people (church directory autofill), /api/parse (DeepSeek reads pasted text), /api/signups (n8n sign-ups). /api/planner (js/sync.js) autosaves the house list with every earlier version under data/planner/, and run progress; newest change wins, the other goes to history. Restart serve.py after changing it. /approve and /api/leader: David lets one leader in.
- `data/` is git-ignored and private (church directory, David's addresses). Never commit it or print it.
- Pages: index.html (planner + run screen, js/app.js, js/run.js), display.html (one live page for everyone: ONLY the current house with its address, never the next one), go.html (other carolers follow the leader), signup.html + qr.html (church sign-up form, stores to n8n data table carol_signups).
- Leader access: lead.html (public link `/lead`, js/lead.js) asks to join; David approves on `/approve` (tailnet only, serve.py), which locks it to that one phone. The list travels through the n8n workflow and table `carol_leader` (code in n8n/carol-leader.js, owner key in data/leader-key.txt); everything there is deleted from 2026-12-29. Old go.html links still open.
- Map tab (index.html#map) and the leader's Map and houses tab: js/map.js draws pins and the road line, js/order.js holds the reorder rules (sung and current houses never move). Leaflet loads only when a map opens; everything else must work without it.
- Addresses: js/geo.js findHouse/suggestHouses only accept the typed house number (Photon, then US Census, then Nominatim); a street-only match is `approx` and needs "Add it anyway". "Upload image" (js/intake.js) reads screenshots; both use addHouses in js/app.js.
- Look: checked with the Hallmark skill (Vollkorn headings, system font body, no pills, tracked caps or dot-joined text). Users are not tech savvy and on iPhones.
- Live status: MQTT over WSS (HiveMQ), js/live.js. Times always Pacific (js/tz.js). Routes start at Ebenezer Church (js/store.js DEFAULT_START). Dark mode default (js/theme.js).
- Decisions: one route per session; phone first (iPhone, some Samsung), clean and simple; Start, then Done here / next house, confirm the next house by name before its address shows, separate Get directions; no Bratkov Digital branding yet; functionality before visuals.
- Build board (view only, screenshots): https://claude.ai/artifact/7mxZtHJkfurjptM7k5seEw (artifact slug 36ddcd5d-0889-432d-9d5c-cac5496ffbcc, db items/<id> with images from shots/*.png). Do not poll it.
- Token rules for this chat (David, 2026-12-25). Every message David sends resends this whole chat, so keep the chat itself tiny:
  - This chat is a dispatcher. Do not read code, run tests, or open screenshots here. For each change, start ONE background general-purpose subagent (not a fork: forks copy this whole chat) with a short brief: the change in David's words, the files likely involved, "test it, look at your own screenshots, commit and push when tests pass, update the board item, reply in under 60 words".
  - David sends bursts of quick messages. If a subagent for that SAME job is still running (a correction or detail), pass the new message to it with SendMessage. A different job (e.g. map tab vs. server saving) gets a fresh subagent, never queued onto a running one: start it now if the files don't overlap, otherwise when the current one finishes. Answer him in one short sentence.
  - Even "look into X" or "what did that mean" questions about the code go to a subagent; don't grep the code here.
  - Each brief also says: grep for the spot and read only those lines, no whole reads of app.js/run.js/index.html; screenshot only the relevant part at a small size; stop and report once done, or at ~150k context commit and report. Use model "sonnet" for routine jobs, Opus (default) for hard ones.
  - See "Lean sessions" in CLAUDE-SHARED.md for the general rules.
  - Never Read images or big files here; never paste tool output into chat. Relay only the subagent's short result.
  - When this chat passes about 80k tokens or the topic changes, tell David to send /clear (CLAUDE.md reloads, nothing is lost: the repo and board hold the state).
- Subagent workflow: test with Playwright (node_modules in /home/david/.claude/jobs/b771a59a/tmp/pw or install your own), look at screenshots before saying done, commit and push to main when tests pass.
- Server rules in ~/.claude/CLAUDE.md apply (docker, systemctl, sudo, caddy, /etc need a direct question to David).

# Carol Route (caroling route planner)

Owner: David. He talks from the Claude phone app, often by voice. Short plain replies, no em dashes, no text between tool calls. Only bring him big decisions.

- Static site, plain ES modules, no build step. Tests: `node --test test/*.test.mjs`.
- Public: GitHub Pages from `main` (https://david-bratkov.github.io/caroling-route-planner/). Pushing to main deploys.
- Self-hosted copy: `python3 serve.py 8797` (127.0.0.1 only) behind https://server.tailc426bf.ts.net:8946. serve.py adds /api/resolve (map short links), /api/people (church directory autofill), /api/parse (DeepSeek reads pasted text), /api/signups (n8n sign-ups).
- `data/` is git-ignored and private (church directory, David's addresses). Never commit it or print it.
- Pages: index.html (planner + run screen, js/app.js, js/run.js), display.html (one live page for everyone: ONLY the current house with its address, never the next one), go.html (other carolers follow the leader), signup.html + qr.html (church sign-up form, stores to n8n data table carol_signups).
- Live status: MQTT over WSS (HiveMQ), js/live.js. Times always Pacific (js/tz.js). Routes start at Ebenezer Church (js/store.js DEFAULT_START). Dark mode default (js/theme.js).
- Decisions: one route per session; phone first (iPhone, some Samsung), clean and simple; Start, then Done here / next house, confirm the next house by name before its address shows, separate Get directions; no Bratkov Digital branding yet; functionality before visuals.
- Build board (view only, screenshots): https://claude.ai/artifact/7mxZtHJkfurjptM7k5seEw (artifact slug 36ddcd5d-0889-432d-9d5c-cac5496ffbcc, db items/<id> with images from shots/*.png). Do not poll it.
- Workflow: hand larger pieces to subagents to keep this chat lean; test with Playwright (node_modules in /home/david/.claude/jobs/b771a59a/tmp/pw or install your own), look at screenshots before saying done, commit and push to main when tests pass.
- Server rules in ~/.claude/CLAUDE.md apply (docker, systemctl, sudo, caddy, /etc need a direct question to David).

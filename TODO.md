# Open work (moved off the build board, 2026-12-25)

The builder chat delegates each of these to a background helper; David only hears about big decisions.

1. Live status can still be faked by anyone who has the caroling link (accepted by David for 2026-12-25): the link's code both reads and writes. Strangers without the link can neither read nor fake it, but can blank the stored message until the leader's next update (within a minute). A leader-only signature would close both.
2. Church directory refresh. Autofill uses an old Planning Center list (data/directory.json, 86 households) because the Timely Church connector gives no street addresses. Sign-ups from signup.html now add current addresses; consider merging new sign-ups into the directory. Ask David only if a Timely CSV export becomes available.
3. "Home from" time is not applied: sign-ups have an earliest time, but the house card has no earliest-time field. Decide whether the optimizer should use it (keep the plan screen simple).
4. Live page test script (/home/david/.claude/jobs/b771a59a/tmp/pw/live-one.mjs) still expects the next house; update it to the current-house-only page.
5. Visual design pass (paused): David wants visual demos only after features settle. Old variants in variants/ use outdated flows.
6. Clean up the URLs (David, 2026-12-25). Make the links people see short and tidy: the github.io address, the :8946 self-hosted address, page names (display.html, go.html, signup.html) and any long link parameters. Keep already shared links and printed QR codes working. Ask David before buying a domain or touching caddy.
7. After GitHub Pages is taken down: remove https://david-bratkov.github.io from the allowed addresses in the n8n workflows carol_leader and Carol Route - sign-up form.
8. Text the next family (David, 2026-12-25; planned, not started). When a leader taps Next house, send an SMS to the owner of the house the carolers are now heading to, so they know the carolers are on the way. To settle first: which SMS service and its cost; the sign-up form must ask permission to text; where the phone number comes from (sign-ups have one, pasted houses may not); the wording and language (Russian, Ukrainian, English). It must send once per house even with several leaders tapping, wait out a quick Undo, and never hold up Next house when a text fails.

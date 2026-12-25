# Variant c-porch: "Porch light"

Green leads; the window-light amber from the illustrations (#e8c178) is the one
accent, used only for "you're next / on the way / at your door" moments (household light
bar and porch glow, the Go next-card top edge and status pill, the arrival prompt).

## What changed vs the base
- Household page is a poster: carol-door.webp beside (wide) or above (phone) a big
  status headline. A glow over the porch lantern turns on as the carolers get closer:
  dim at waiting/idle, faint at N away (green bar), brighter at next, strong at on the
  way (amber bar), full and breathing at your door (page turns night green), soft at
  visited, off when done (picture dims).
- Admin: title, compact carol-hero.webp band, flat route switcher, then the Houses card
  (big address box) first, Route details after it. Results column unchanged.
- Go view: practical card, 72px Navigate, status pill moved under the address.
- Space Grotesk only, shared green tokens, app icon in header (owner branding removed 2026-12-25)
  footers. Light default, green-black dark mode.

## Hallmark pass (sloplint, app scope)
Before: 2 FAIL, 47 REFLEX, 10 WARN. After: 0 FAIL, 0 open REFLEX.
- 54 eyebrow: "Next house" no longer sits above the name; it is a status pill beside the ETA.
- 62: porch glow visible at rest (opacity .12), not script-dependent.
- 38iii false positive from the `.display` class: main uses class `poster` (id `display`
  kept, display.js only uses ids); the light bar moved to the detail line.
- 40: pin text and late-pin colours got their own tokens (contrast fixed in dark mode).
- F1/F2/F23: typographic quotes, true ellipsis, meta description on display.html.
- Floor: every colour/font tokenised, overflow-x clip on html and body, no tracked caps
  labels (base had uppercase stat/next labels), focus-visible everywhere, reduced motion
  kills the breathing glow and transitions, stamp at top of style.css.
- Waived 24b (base spacing kept so JS-built rows line up); dismissed 41 and 49 on record.
- Render tier not run (no puppeteer-core on this box).

## Shared-code notes (not edited)
- manifest.webmanifest start_url points at the root index.html, so an installed app opens
  the base design, not this variant.
- app.js fetches ../data/starter.json, a 404 on the public build (harmless, expected).

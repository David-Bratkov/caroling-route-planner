# Variant a-ledger ("Ledger")

Bratkov Digital light palette, calm and precise. Green only for primary actions and on-time state.

- Admin: Houses card (big address box) comes first, "Start and timing" second. Right column is
  Optimize, then the arrival timeline (times in a left rail, dotted drive legs, green node = on time,
  red = late), then a smaller map, then Share. Stats are a hairline ledger row in tabular numerals.
- carol-map.webp appears only in empty states: no routes yet (with New route promoted to primary)
  and over the map while a route has no houses.
- Go (#go): white ground, one 96px green Navigate button. Arrived/Done are solid ink so Navigate
  owns the green; Start is green because it is alone. Arrival prompt is a green-bordered card.
- Household: light status card, small carolers crop from carol-hero.webp, big headline that turns
  green (with a green edge) when the carolers are coming, next, or here.
- Dark mode: green-black grounds (#0b120e), lighter green text, dimmed map tiles.
- No shared JS changes needed. Note: when served by serve.py, data/starter.json seeds a route on first
  load, so "No routes yet" only shows if that file is absent.

## Hallmark pass (sweep as app screen, genre modern-minimal)

- Floor: overflow-x clip on html and body; all colours and the font through :root tokens (pins,
  popups, scrims included); no tracked-caps labels (stat, next, household labels now sentence case,
  untracked); text-wrap: balance on heads; reduced-motion fallback kept.
- Fixed FAIL 15: the input focus ring no longer fades in (box-shadow removed from the transition).
- Fixed F24 (border plus wide shadow on autocomplete and dialog), F1 curly quotes, F2 true ellipsis,
  F23 meta description on display.html, 24b spacing moved onto the 4px scale.
- Waived 54: #next-label is live state written by app.js ("Next house", "Singing at"), drawn as a
  status chip rather than an eyebrow. Waived 38iii: the whole household headline changes colour, not
  one word. Dismissed 41 (false positive from dark tokens) and 49 (long labels wrap cleanly).
- Stamp at the top of style.css. sloplint final: 1 FAIL (54, waived), 2 REFLEX (waived).

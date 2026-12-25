# b-night: Night shift

Built for standing outside on a dark December evening. Green-black ground derived from
Bratkov green (#0c1a13 / #12261c), cream text (#f3eedf), #15803d for fills and a brightened
#5fd38a / #3fbf6e for green text and the map route line. Light mode is the daytime twin
(Bratkov light tokens: #f7f8f9, #1a1d21, #126b33 green text). Space Grotesk only.

- Go view (the star): state chip, giant house name, large tabular ETA line, 84px Navigate,
  84px Arrived / Done buttons in a sticky bottom thumb zone, Skip/Undo side by side.
  The arrival prompt is a bottom sheet with its own scrim over the thumb zone.
  A "Dim" toggle (ui.js, visual only, saved in localStorage under
  carolroute.variant.b-night.dim) swaps to a darker, lower-contrast palette on the Go view only.
- Household page: carol-hero.webp full-bleed behind a top-left headline over the open sky,
  with a top-heavy scrim; light mode shows the scene as a rounded plate beside (wide) or
  above (phone) the headline. Status tones colour the whole headline green for "coming" and "here".
- Admin: base layout, dark-friendly surfaces, bigger add-house box (60px, 20px text),
  map tiles slightly dimmed in dark mode, carol-map.webp shown in the no-routes empty state.

No shared JS changes needed.

## Hallmark pass (sloplint --scope app --genre atmospheric)

Started at 18 FAIL, 65 REFLEX, 8 WARN. Changed:
- Dim palette literals lifted into :root tokens (--dim-*); the dim block only references tokens (48).
- Input focus ring no longer transitions box-shadow, so it appears instantly (15).
- Pure #fff tinted toward the green anchor (#fbfdfb / #fdfefd) for surfaces, ink and pins (7b).
- All padding, margin and gap values snapped to the 4px scale (24b).
- Removed the side-stripe accent on the ETA line (3); removed the shadow from the
  autocomplete list and dialog so each commits to a hairline edge (F24).
- text-wrap: balance on headings (F3); hover styles wrapped in @media (hover: hover) so
  tapped buttons do not stay tinted on phones.
- Labels are sentence case, untracked (stat labels, Go state label, household labels) (54/67 house rule);
  no uppercase tracking anywhere.
- Typographic quotes and a real ellipsis in copy (F1, F2); meta description on display.html (F23).
- Hallmark stamp at the top of style.css (20). overflow-x: clip on html and body (34).

Final: 1 FAIL, 1 REFLEX, 2 WARN, all dismissed with reasons:
- FAIL 54 "eyebrow" on #next-label: not a kicker. It is live state text written by app.js
  ("Next house", "Singing at", "Finished") and the heading is only the house name, so the
  heading does not already say it. Styled as a status chip. Removing it would lose state.
- REFLEX 38iii: the whole household headline is coloured by tone, not one word (the gate's own fix).
- WARN 49 (two long button labels without nowrap): nowrap would overflow at 360px.
The chan status dot is functional (connection state, paired with text), not decorative.

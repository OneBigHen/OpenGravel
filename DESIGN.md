# OpenGravel design — the locked rules

Status: **locked 2026-10-26**. Every UI change follows this file. Changing a rule here
needs the owner's yes; a worker who disagrees writes the proposal under "Open proposals"
and keeps building to the current rule. Do not re-ask the owner anything this file answers.

Read with it (still binding, this file wins on conflict):
- `docs/vnext/design/small-screen-v2.md` — phone layout, type scale, spacing, touch sizes.
- `docs/vnext/design/maps-for-riders.md` — what taps, holds and drags do on the map.
- `docs/vnext/design/token-inventory-2026-10-26.md` — what the stylesheets held before v3.
- `.fable/…` papers named below left the repository on 2026-12-23; read them with `git show 357128fa:.fable/NAME`.

## 1. Who and where

A motorcyclist. Plans on a laptop or phone; rides with the phone mounted on the bars,
screen always on, often gloved, in sun, rain and dark. Primary device: iPhone Pro Max
(440 px wide) in Safari or added to the Home Screen. Must also hold up at 320 px, on
iPad and on a 1440 px desktop.

## 2. Direction: "trail instrument"

Premium technical-outdoors. Quiet, warm, exact — a good GPS unit and a paper map, not a
glossy app. The map is the hero; chrome is calm and solid.

- **Glass only over a live map (2026-11-10).** Chrome and sheets that sit directly on the map
  (top search, chips, map buttons, home pills, plan sheet, desktop rail, From / To card, ride
  cards) are frosted glass: `--og-glass` for chrome, `--og-glass-dense` for panels that hold
  sentences or ride numbers. One recipe: 1px `--og-glass-edge` border, the fill,
  `box-shadow: var(--og-glass-highlight), var(--og-glass-shadow)`,
  `backdrop-filter: var(--og-glass-blur)`. Nested blocks use `--og-glass-well` or hairlines,
  never a second blur. Pages with no map behind them (Library, Settings) are solid
  `--og-surface` cards with a `--og-line` border on the fixed topographic backdrop
  (`public/textures/topo.svg`); tokens.css turns the glass tokens solid on those pages. Solid
  also when the browser has no backdrop blur or the rider asks for reduced transparency.
- **Selected is a solid fill (2027-01-02).** A chosen option among several is filled: dark slate by day, pale at
  night (`--og-selected` with `--og-on-selected`), never an outline. A chosen ride is the exception: it wears its line's
  plum. The action colour fills only the one primary action of a screen and a switch that is on. A disabled primary
  action is the same colour at 45% opacity, never a grey slab.
- **Shape (2027-01-02).** Buttons, chips and search fields are pills; cards 20, sheets 30. Options and quiet buttons
  are soft wells (`--og-glass-well`) with no outline. No cut corners or slanted edges.
No glow, no gradients on controls.
- **No dead space.** The tab bar is docked (Google Maps layout, 2026-10-27) and the Plan
  sheet sits flush on it; lists are compact rows (Explore: 96px thumbnail rows); wide screens use their
  width (Settings in two columns, route page = 420px pane + full-height map); an empty or idle
  state sits at thumb height, never alone in the middle of a blank screen.
- One primary action colour (forest green). The chosen route is plum. Everything else is
  neutral. Colour means something or it is not used.
- Type does the hierarchy: few sizes, strong weights, tabular numbers for ride data.
- Hairlines inside sheets; a single soft shadow only on things that float over the map.

## 3. Themes: exactly two

`data-theme="day" | "night"` on `<html>` (Auto picks by phone setting and sun; already
built in `src/ui/appearance`). No third palette: the old base `:root`, the
`prefers-color-scheme: dark` block and the "glass" layer collapse into these two.

**Night means the whole screen is dark, map included.** Never a light basemap under Night
chrome. Night basemap: OpenGravel's own "Night terrain" (Mapbox Outdoors repainted at load
time: hillshade, forest, contours, gravel in tan, unknown surface never tan, no pure white;
spec in `.fable/DESIGN-PICKS.md` §2) when a Mapbox token is configured, otherwise OpenFreeMap `dark` (`https://tiles.openfreemap.org/styles/dark`).
The translucent night scrim is only a last-resort fallback for a basemap with no dark style.

## 4. Tokens — one file, one name per job

All tokens live in `src/app/tokens.css`. Stylesheets use `var(--og-…)` only: no literal
colours, radii, shadows or font sizes outside tokens.css (map style code in TS is exempt
but must use the same values).

Colour (semantic names; values per theme):

| token | job | Day | Night |
|---|---|---|---|
| `--og-bg` | app background behind pages | `#eaeef1` | `#0b1318` |
| `--og-surface` | sheets, cards, tab bar | `#fafbfc` | `#15212a` |
| `--og-surface-2` | wells, inputs, selected rows | `#e2e8ec` | `#22313b` |
| `--og-ink` | primary text | `#13202a` | `#eef3f5` |
| `--og-ink-2` | secondary text (≥4.5:1 on surface) | `#43525c` | `#a9b7bf` |
| `--og-line` | hairlines | `rgb(15 26 21 / 12%)` | `rgb(255 255 255 / 9%)` |
| `--og-line-strong` | input borders, dividers that must show | `rgb(15 26 21 / 24%)` | `rgb(255 255 255 / 16%)` |
| `--og-primary` | the primary action, switches on, maneuver card | `#9a3412` | `#ff9a5c` |
| `--og-selected` | solid fill of a chosen option among several | `#1a2a35` | `#dce5e9` |
| `--og-on-selected` | words on that fill (`--og-on-selected-2` for the second line) | `#ffffff` | `#13202a` |
| `--og-on-primary` | text on primary | `#ffffff` | `#25120a` |
| `--og-primary-text` | green used as text/icon | `#8c2f10` | `#ffb083` |
| `--og-route` | the chosen route line + its row tint | `#7b4fa0` | `#b48ae0` |
| `--og-route-alt` | alternative routes | `#7d8a84` | `#7d8a84` |
| `--og-record` | recording dot, live track | `#d65a36` | `#f0805c` |
| `--og-danger` | errors, destructive | `#b3261e` | `#f0937f` |
| `--og-warn` | warnings | `#8a6200` | `#e5c07a` |

Existing token names (`--og-paper`, `--og-go`, `--og-ember`, …) become aliases of these
while code is migrated, then are deleted. Contrast: body text ≥ 4.5:1, ride numbers ≥ 7:1
in both themes, checked by test.

Type: Plus Jakarta Sans (body), Outfit (display titles, ride numbers). The five sizes of
small-screen-v2 §1 plus the ride scale of §5. Numbers use `font-variant-numeric: tabular-nums`.

Space: 4 · 8 · 12 · 16 · 24 · 32. Radius (2026-12-25): `--og-radius-control` 12, `--og-radius-card` 18,
`--og-radius-sheet` 26, `--og-radius-pill` 999. Shadow: `--og-shadow-float` (map controls,
floating cards) and `--og-shadow-sheet`. Nothing else.

Breakpoints (only these): phone `< 761px`, tablet `761–1180px`, desktop `≥ 1181px`, plus
`(max-height: 500px)` for landscape phones.

## 5. Screens

Phone layout: small-screen-v2 §2–§6 (map ≥ 60 % while planning, ≥ 80 % riding; one sheet
with peek/half/full; ≤ 2 floating map controls; glass tab bar docked to the bottom edge,
hidden while riding and while a route is on the map).

On phones, Library and Settings share a **Ride · Library · Settings** bar. The menu also offers Day / Night. Home keeps navigation over the map.

Home: one question on top, one sheet with up to three rides from where the rider is, one Start.
The map runs behind the sheet.

Route preview: the chosen ride is a hero — its name as a plum eyebrow, the time large in
green, distance beside it, the measured reason under; other candidates are quiet rows under
it, one tap to switch. Start is a full-width green pill.

Desktop (≥ 1181px): left planning rail 400px, map fills the rest, the same sheet content
lives in the rail; tab destinations are a top bar. Tablet: phone layout with a wider sheet
(max 560px) anchored left in landscape.

Ride screen: maneuver card at top (primary green in both themes), map, one slim strip
(speed · distance left · arrival), one right-edge column of 56px controls. Night ride
screen is fully dark.

Status and errors: one line inside the sheet, never over the grab handle, never covering
the primary button.

## 6. Proof — "done" means the gallery says so

`npm run shots -- --devices iphone17promax,iphone17,desktop --map real --themes light,dark`
(scripts/og-shots) is the visual gate. A change is done when:
1. the gallery shows the change on every affected screen, both themes, no clipping/overlap,
   no light map under Night;
2. `npm run lint`, `npx tsc --noEmit`, `npm run test:unit`, and the affected
   `test:e2e:critical` specs pass;
3. once the owner approves v3, screenshot baselines are recorded and any unapproved visual
   change fails the gate.

## Decision log

- 2026-12-25 Where you are, and quieter section names. The Ride / Library bar tints the place you are in the
  link colour, as iOS tab bars do, so it no longer reads as two equal words. In the ride question, Time, Roads
  and Leave are small grey section names under the one title, the same voice as the Layers sections.
- 2026-12-25 Where to? and the Library, lighter (owner: "less slop, more professional and sleek"). The stops
  (Gas, Food, Coffee...) are hairline outline tiles, not beige blocks, and New trip / Stop on this ride takes
  the 1.5px ring (§2). Place results and Library rides are rows whose rule starts at the words, as iOS lists
  do, and each ride's line sits on its own rounded tile. Both screens now have screenshot baselines.
- 2026-12-25 Layers, quieter (owner: "less slop, more professional"). The sheet stays solid where it docks (the
  2026-10-27 rule). Its header loses the divider, the close is a round quiet button, and section names are
  sentence case instead of spaced capitals. A chosen map look and the open Layers button wear the neutral
  1.5px ring and ink name (§2), not a rust fill. A layer tile that is on is a switch, so it keeps the green
  ring, thinner.
- 2026-12-25 The sheet’s glass sits on its own background layer. A filter on the sheet itself clipped the map controls in landscape and on desktop. The desktop home pictures now show Where to and the location arrow on the map.

- 2026-12-25 Recovery on the home and Library. Keep a map retry visible, show failed saves and plans in the sheet, and leave saved rides available when the catalog fails. At phone widths a weather warning gives up its sky icon to leave room for Where to.

- 2026-12-25 Glass and rounder corners (owner: "rounded corners, glass theme, sleek, super aesthetic", and no
  "slop"). The glass is real now: chrome over the map is 74% fill with a 22px blur, panels that hold sentences
  and ride numbers 88% (Night 72% / 86%), a white top highlight and a hairline edge. The home's ride sheet is
  that dense glass, so the map shows through at its edge and words stay at full ink. Corners grow everywhere:
  controls 12, cards 18, sheets 26. Shadows are softer and wider, and sheets move on the iPhone's own curve
  (280 ms). The ride question's choices are hairline outlines like the ride cards, the picked one filled, and
  a weather warning stays a glass pill with its glyph and words in red instead of a red slab. Reduced transparency,
  or a browser with no blur, still turns all of it solid.
- 2026-12-25 The home, less blocky (owner: "I don't like how blocky it all looks and feels"). No new look: the
  locked rules above, applied where the redesigned home had drifted. The pills and round buttons over the map wear
  the glass fill, edge and soft shadow (§2) instead of solid slabs with a heavy shadow (no blur: at 96% fill it
  would not show), the weather pill too unless it warns. Start
  is the full-width pill §5 asks for. Save and Share are quiet round outlines beside it, so Start is the only solid
  shape in the row. A chosen ride card wears the 1.5px ring (§2), not 2px, and is the only filled card: the
  others, and the "Keep this road" chip until it is kept, are hairline outlines. Colours, sizes and layout stay.
- 2026-12-22 The redesigned home, as a preview (`/?ui=next`, or Settings > More >
  New home). It opens with up to three loops from where the rider is: one
  question on top, one sheet, one Start, two places (Ride, Library). The locked
  rules above still govern what everyone opens; both homes use the same tokens
  and the same ride. While both exist the CSS budget holds both; deleting the
  old screens brings it back down.
- 2026-12-22 The redesigned ride screen, behind the same switch. The turn card is slate in both themes, one line until
  500 m or 25 seconds before the turn, then large. Far from the start only the start card asks. A paused ride shows the map
  with one Resume on its card. The ride screen everyone else sees keeps the rules above.
- 2026-12-22 Day map, behind the same switch: OpenGravel's own "Day terrain" (`day-terrain-style.ts`), the partner of
  Night terrain: warm paper land, sage woods, brown hill shade, pale gold main roads, recorded gravel in tan `#b07a35`.
  An unrecorded surface keeps the plain road colour. Mapbox Outdoors and OpenFreeMap get the same colours.
- 2026-12-22 Leaving later, behind the same switch: the question also asks when (Now, Tomorrow 9 AM, a time of the rider's
  own) and the pill leads with the day. The rides are planned, and their light judged, for that time; once it has gone by
  the ride leaves now. A Library, saved or imported ride asks in its sheet and keeps its exact line. A saved ride offers
  "Keep for no signal" under Start.
- 2026-12-22 Sharing, behind the same switch: Share stands beside Start and Save, and one panel holds the name, two
  privacy switches (both on), one Share button, and copy, GPX and remove below it. A friend's link opens on the ride page.
  In both layouts the link unfurls in a message as the ride: name, miles, time and its line on a map, never more than
  the public page already says.
- 2026-12-22 Both layouts: the after-sunset stretch of the picked ride is a solid, deeper version of the line, under its
  gravel band. It was a see-through veil that showed every overlap. A ride dark from start to finish is not dimmed.
- 2026-12-22 A Library ride's own page, behind the same switch: the home's map and sheet holding that one ride, with
  the same numbers and one Start that starts it (from far away it guides the rider to its start first). Everything the
  old page held is in the sheet. Start of any kind, including one that starts by itself, stops at a ride still open.
  In both layouts the page says "Closures not checked for this ride": it used to promise a check that never ran.
- 2026-12-22 The redesigned Library, behind the same switch. Explore and My rides are one place with four tabs (Rides,
  Things, Saved, Ridden), so the bottom bar has two places. Rows are a hairline apart with the miles on the right; they keep
  their map pictures and credits. The three-place bar stays for everyone else.
- 2026-12-22 On the redesigned home a ride keeps its own name on its card, and other rides asked for over it leave from
  the rider. "Go back to ..." returns that exact ride, never a new plan of it. "Go to a place" searches in the same sheet.
  The bottom bar looks the same on Ride and Library.
  Start never runs over a ride that is still open: it points back to that ride first.
  Since the same day this holds in both layouts, and a new ride planned over an open one is its own ride.
- 2026-12-22 The redesigned home, made compact (owner: "not space compact for small screens"; a cream-and-serif restyle
  was tried and refused as AI-looking, so the look here stays the app's own). The rides stand side by side, each with
  its time, miles and a strip of its road from start to finish: green paved, gold gravel, dotted where nobody recorded
  it. Each line on the map wears the same time. No swiping. The panel is 218 px on a 390 by 844 phone (it was 308),
  the bottom bar is gone and Library sits at the top. Pulled up, the map belongs to the one ride.
- 2026-12-22 Explore > Things is a list, not cards: one row of about 66 px each with day and time, name, one true fact
  and a small picture; nine or more fit a phone. Events run by the clock, places that are good any day sit below. It
  opens by itself when location is already allowed and never asks on its own. One row of choices: day and distance.
- 2026-12-22 The map opens on roads. Happy hours and events are off until the rider turns Places on under Layers.
- 2026-12-22 The ride map shows the side roads. "Dark roads, one bright line" holds while planning; on the handlebar
  screen roads keep full strength and lift from zoom 13 to 15 while contours sink. Direction arrows point the way you
  ride. Heights are in feet.
- 2026-12-22 A ride that starts far away never shows a time back from here: it shows how far its start is.
- 2026-12-16 Rider grill (simulator QA). Phone tab bar is 52 px plus the
  home-indicator inset, not taller. The phone map home gets one "Rides near
  you" pill. After × an empty lowered sheet disappears and only Undo floats;
  a dropped start or an opened sheet still shows it. The compact trip pill
  names the ride. Rider-picked roads draw fainter (0.45, 1 px) so the route
  stays the strongest line.

- 2026-12-12 Ride screen. Put the direction arrow on a light inset and give
  the distance number more weight than its unit. Menu keeps a 56 px target
  and a label even at 320 px. Use the width of each readout to size wide
  numbers. When location is blocked before a fix, show Retry in the card.
  Keep unsaved changes visible independently of recording status.

- 2026-10-25 Small-screen v2 rules; maps-for-riders interaction contract.
- 2026-10-26 This file. Direction "trail instrument". Two themes only; glass layer retired.
  Night = dark basemap. Single tokens.css. Visual gate = og-shots gallery.
- 2026-10-26 Night `--og-primary` #1f8a4f → #1c7f49: white on #1f8a4f is 4.37:1, under this
  file's own 4.5:1 text rule; #1c7f49 is 5.0:1 (tests/unit/ui/contrast-tokens.test.ts).
- 2026-10-26 Owner: glass for floating map chrome to give the map more of the screen.
  `--og-glass` (surface at 82% Day / 78% Night, blur 20–22px); solid when the browser has
  no backdrop blur or the rider asks for reduced transparency. Sheets and the ride screen
  stay solid.

- 2026-10-27 Owner: "better than Gaia GPS; tons of dead space, ugly, no glass theme, not space
  efficient". v4 = glass everywhere (§2), topo backdrop, floating tab bar and sheet, compact
  Explore rows, map-first route page, two-column Settings on wide screens. Supersedes v3's
  "solid sheets and cards" and small-screen-v2's docked tab bar.

- 2026-10-27 Owner: Google Maps layout — tab bar docked to the bottom edge, Plan sheet flush on
  it, From / To card while a route is on the map (#162, #163). Supersedes v4's floating tab bar.
- 2026-10-27 Owner (mobile UX handoff, PR #165, "full authority, make a sleek gorgeous routing
  app"): three-tab bar (Map · Explore · My rides), Settings + Day / Night behind a named Menu on
  every page, chromeless home with floating Loop / Record / Free Ride pills, route-preview hero,
  ride Menu sheet as one grouped list. The concept images were direction, not specs: their
  floating tab bar was not adopted (the owner's own docked choice stands) and no ride control
  was removed. "Ride this" keeps the catalog line across reloads until the rider edits it.
- 2026-11-10 Owner (90-day plan, milestone 3, "one clean front door"): the map's first screen is
  search, Loop and Ride, with nothing else competing. The Ride / Hike switch left the Menu for
  Settings (Ride stays the default); music already lives in Settings; traffic cameras and the AI Ask
  button are now Settings switches, off by default, and put themselves back where they were when
  turned on. No change to tokens or the glass recipe.

- 2026-11-10 Owner ("they all look good, provide me a world class app"; three picks decided by the
  design lead, `.fable/DESIGN-PICKS.md`): selected controls are neutral. Green fill is only the one
  primary action of a screen, a switch that is on, the maneuver card and the home Loop pill; every
  one-of-several choice uses `--og-selected` fill, `--og-ink` text at 700 and a 1.5px
  `--og-selected-ring` (Day `#fdfcf9` / `#0f1a15`, Night `#2b3833` / `#9aa19d`).
  A disabled primary action is never a grey slab. Supersedes the `--og-primary` job "selected control".
- 2026-11-10 Owner (same hand-off): Night basemap is OpenGravel's own "Night terrain" style on
  Mapbox Outdoors sources: green-black land, forest tint, hillshade, contours, gravel in tan,
  unknown surface dotted, no pure white. OpenFreeMap `dark` stays the no-token fallback.
  Supersedes §3's `navigation-night-v1`. Spec: `.fable/DESIGN-PICKS.md` section 2.
- 2026-11-10 Owner (same hand-off): glass only on chrome and sheets that sit on a live map. Pages
  with no map behind them (Explore, My rides, Settings, dialogs) and the docked tab bar use solid
  `--og-surface` cards with a `--og-line` border on the topo backdrop. Supersedes v4's
  "glass everywhere" (§2).
- 2026-11-10 Owner (same hand-off, `.fable/MAPWOW-BRIEF.md` W1 + W5): the first map opens with
  gravel, twisty roads and "Rider-picked rides" on — tan dashed, orange and thin plum — and one
  glass legend chip at the bottom-left that opens Layers. A saved layer choice always wins, and
  turning a layer off sticks. The chip is a legend, not a control: the home screen still keeps only
  search, Loop and Ride. Layer data loads after the map's first paint.
- 2026-11-11 Owner (round 3 plan, restructure call 1, R3-1 "saved means exact"): opening a saved,
  imported or curated ride shows its stored line with its saved miles, time and surface, and never asks
  the router. One secondary "Plan it again" button under the ride replans the saved request and says
  once what changed. A ride saved before lines were kept replans once and says "Planned again: the saved
  line was not stored." An imported track whose ends meet within 150 m opens as "Loop from <place>".
  A saved line's closure check reads "out of date", never a clear result from another day.
- 2026-11-11 Owner (round 3 plan, R3-4 "one instrument", calls 3, 4, 7, 8, 9): every route — loop,
  destination, curated, saved, imported — shows one summary on every tier: its name (a ride's own name
  wins, never "To <place>"), the time large in green with miles beside it, the three truth lines (an
  unmeasured surface says "Surface unknown"), then Start (primary), Save and Share in one row. Save is
  one tap under an automatic name ("Rothrock loop, 53 mi"); the button reads "Saved" and a pencil
  renames in place; no name box and no "draft" wording anywhere. Compare rows are named by what they
  measurably are ("Most dirt", "Twistiest", "Fastest") else "Option 2"; "Back to ride" leads the list.
  Auto theme follows the sun at the rider's place on every page. Start shows the ride screen at once
  with the route outline over the loading map; the "couldn't open" page appears only on failure. The
  laptop's first screen offers a live green "Make my loop" (from the rider's position); the shape
  switch itself still opens on "To a destination" so the destination box stays one tap away.

- 2026-11-11 Owner (round 3, R3-2): every ride records from Start, guided or free, and a
  finished ride ends with one **ride card**: solid `--og-surface` on a `--og-line` hairline (never
  glass), the ridden line in plum at full contrast, the ride's name or "Ride, Nov 11", four numbers
  in Outfit (miles, moving time, dirt miles, climb) and Done / Share / GPX. Unknown surface is
  reported as unknown miles, never counted as paved or gravel; a number with no source is an em
  dash. Share draws the same card as a 1080×1350 PNG in the browser (Web Share, else Save picture).
  My rides tabs are **Saved** and **Ridden**, and `/rides?tab=ridden` opens Ridden.

- 2026-11-12 Owner (routing round, RM-3 "planning stops waiting on things no rider sees"): the
  "Routing methods" block, its curve comparison and its Jev reading leave the result screen. They
  changed no route and reported experiments; the ride summary, choices and truth lines are unchanged.

- 2026-11-11 Owner (round 3 plan, restructure call 12, R3-7 "Keep for no signal"): the one offline control
  is a **Keep for no signal** switch on a saved ride (My rides, ride details), showing progress and then
  "Kept, 3 MB"; a full phone or a failed tile says so in one red line and the switch goes back off. It
  keeps OpenGravel's own Protomaps tiles half a mile either side of the line (zooms 8 to 14), never the
  Mapbox style, so with no signal the map redraws in the Protomaps day flavour. On the ride with no signal:
  one neutral chip "No signal, kept ride" (just "No signal" when the line is not kept), no reroute, and the
  server rows (weather, gas or food, new route) shown disabled with "No signal". Settings lists kept rides
  with their size and Remove, and is silent when none are kept.

- 2026-11-12 Owner ("the phone is the primary experience… the map is so damn small… everything is a
  white line"; #221 map first, with Fable's PF-1 and ship list): the ride line is the top line. It is
  drawn above every basemap road, bridge and path line and under road names and place labels, so no
  street stripe runs through it. Choices are teal / amber / sky with a dark edge, and the bar on each
  Compare row is its line's colour. While a ride is shown the discovery layers drop to 35% and the
  Gravel / Twisty legend hides. On a phone the directions sheet at half is capped at
  `max(40dvh, 252px)` and holds the answer, Start / Save / Share and Compare rides (44px); Options,
  Edit route and the weather line wait in the full sheet so half never cuts a row. Peek has the same
  cap with less in it (answer and Start), so it is never taller than half. Compare at half drops the
  Roads / Surface chips (still in full and Options), grows to `max(40dvh, 300px)`, uses 56px rows and
  pins Start / Save / Share at the bottom.

- 2026-11-12 Owner: credit for imported rides. Every ride we did not make shows one quiet caption-sized
  line, "Route by <author> · <source>", with the source linked to the original when we have a URL
  ("Route from Roost GPX locker · author not named" when the source names nobody). It sits on the
  Explore card (plain text, the card is a link), the ride page header, the map card, the ride story
  byline and the shared-ride page, and is written into GPX exports. A ride the rider made shows no
  line. Credit rides on the ride's provenance, so save, copy, fork and share never drop it.

- 2026-11-13 Owner (picks by Opus and Fable, `.fable/LIBRARY-PLAN.md`): Explore covers the whole country. On a
  phone it has a list view (solid cards) and a map view (glass chrome on the live map), switched by one floating
  pill above the tab bar; tablet and desktop show both. The map shows a count per state, then count bubbles, then
  rides as thin plum lines, dashed where the ride is dirt or trail, with neutral glass bubbles and no new colour.
  Ride types read Twisty, Scenic, Dirt, Trails and Big trips. Our own quality is the words "Standout" and "Great
  ride", never stars. A library ride's list thumbnail is its own line shape. A fact a source claims reads "the
  source says"; unknown reads unknown. A ride with a stored line offers "Follow this track"; a ride with no line
  offers the source link first.
- 2026-11-14 QA sweep (QA-10): a surface strip has four possible states, and paved and unknown used
  the same grey, so the bar and its legend could not say which was which. Paved is now one solid
  green (`--og-surface-paved`), unknown is a grey hatch (`--og-surface-unknown`) and never a solid
  swatch, and the same pair is used in the bar, the legend dots and the surface line's own dot —
  including "some of this was not measured", which used to wear the gravel tone's amber.

- 2026-11-14 Library trips and trail areas (L7, L8, `.fable/LIBRARY-PLAN.md`): a big trip's ride page
  reads as **Days and sections** — the source's own section names in order, one day per section, each
  with the miles the source stated, the source's day count when it wrote one, then **Fuel and camps**
  as the source lists them (or "the source lists no …"), then **Good to know** with access, permit and
  season. A trail area is a place, not a line: its source-supplied pin on the map, one action worded
  by how exact that pin is ("Ride to the trailhead" for a trailhead, "Directions to the area" for an
  area), and the same quoted access, permit and season in a **Ride here** block. Both are solid cards
  on the page, tokens only, and neither turns a silence into a fact.

- 2026-12-12 Owner ("improve its UX design look from crappy to awesome"; look calls delegated to Opus,
  see 2026-11-10): v5 polish, tokens and the glass recipe unchanged in spirit. Body text has normal word
  spacing (the 0.1em extra made every line look loose) and headings track tighter. The one primary action
  carries `--og-shadow-action` (a lit top edge and a short green shadow; still no glow, no gradient) and every
  button gives slightly under the thumb (`--og-press-scale`). Radii: control 14, card 18, sheet 24. The ride
  summary's time is 30–38px heavy numerals; the ride's name is headline size, two lines at most; Compare rides
  is a full-width quiet row with a chevron at every width. The planner's map buttons share one glass capsule
  split by hairlines. The selected place's map label is a pill in the interface face, night-coloured at Night.
- 2026-12-12 Polish round (PR #378): the phone map keeps two floating controls, so the 3D button
  leaves phones (tablets and desktop keep it). The search bar says "Search here" and drops the weather
  note on a phone when it only repeats the sky. A GPS start is named by its town ("Loop from State
  College"), never the nearest business. Route facts never break mid-fact; Explore's Recenter and Fit
  routes are glass pills like the map's own buttons; the night toast is a dark card. A missing Explore
  ride uses the not-found card, every Settings on/off is the same switch, and the share sheet's inputs
  are the app's inputs. Tablets get one-column Explore with the map on top and a wider search bar.
- 2026-12-12 Live QA on prod (PR #378): the one-line route pill says "You → Jim Thorpe" (a GPS start
  took half a 320px phone and cut the destination to "J…"). The fastest line is called Fastest on the map
  and in Compare, never "Option 2". With no closure feed for the area the ride says so ("No closure feed
  for this area") instead of "Closure check did not answer". "Climb 2,104 ft" never breaks. The "Found a
  better ride" toast sits left of the map buttons instead of over them. Starting a ride off the line says
  "Head to the route · 300 ft", not "Finding you on the route…".
- 2026-12-13 Owner's three (ride styles, reopen, phone sheet): the full ride sheet on a phone is the whole
  screen under the From / To card (it was capped at 60%, which read as "half"); half and peek keep the map, and a place card, Edit ride
  and Options keep the old 60% cap so the pins stay in view.
  Start, Save and Share stay pinned at the bottom while the ride summary scrolls in the full sheet, as on a
  phone on its side. "Found a better ride" never swaps a Curvy/Backroads ride for one with clearly fewer
  curves, or a Dirt OK ride for one with clearly less dirt. Reopening the app within 6 hours shows the ride it was showing (later, road facts are planned again).
- 2026-12-13 Mixed loops ride some gravel: a Mixed loop leads with the dirt-loop finder's gravel loop when it found
  one inside the time box (closest to a quarter unpaved), and the paved Balanced pick stays a choice. The finder now
  drops an atlas road the router could only ride as an out-and-back (remembered for a day), keeps it out of every
  retry, and corrects its time estimate by the measured 0.8 (owner's Berks loop: 1% unpaved before, 16-19% after).
  A loop with a chosen direction keeps the direction's pick.

- 2026-12-13 Best-roads heat map (owner: "show the best riding roads before I plan"): with the twisty-roads layer on,
  zoomed out the rated roads read as warm clouds where they cluster (heat map, fades out by zoom 13), and every
  rated road gets a soft glow under its line, warmer and wider the twistier it is. The crisp lines keep PF-6's calm
  overview rule.
- 2026-12-13 Native ride basemap: `/api/map-style/day|night` repaints OpenFreeMap (Liberty / Dark) with gravel
  tan (day #b07a35, night #d6a862 at 80%), untagged tracks count as gravel and draw from z12, Night palette after
  civil dusk. The iOS ride screen loads it (saved copy first, stock Liberty if both fail).

- 2026-12-13 Ride flyover: a play button in the map controls (planning only, never mid-ride) flies a tilted 3D camera
  along the selected ride over terrain in 12–30 s, then returns to the overview. The sheet slides away during the flight;
  any touch or the stop button ends it. Time counts only drawn frames (≤100 ms each) so a slow phone never skips it.
  Reduced motion: no flight. Owner asked to keep it (2026-12-13).

- 2026-12-12 Place tabs stay accessible after planning through Stops beside Compare, then five labelled icons in the full sheet and desktop rail.
- 2026-12-12 Nearby categories lead with the closest open result, its reason and the familiar Directions button.
- 2026-12-12 Along the ride, Best stop leads with mile, ETA, detour, local hours and one-tap Add stop with Undo. Gas calls out range gaps and lodging favors dusk or the finish.
- 2026-12-12 Ride summaries put a one-line conditions verdict below Start and Compare. Expand for the next-hour comparison, temperature, wind, sunset margin and the existing hourly strip.

- 2026-12-13 Curve callouts on the ride: the turn card's second column shows the next tight bend on the same road
  ("Tight right · 350 ft", an inverse pill; a hairpin gets an amber ring), measured from the route line itself (radius
  under 70 m, at least 50° of turn); bends on a turn instruction are left to the card. The voice says the tightest
  ("Hairpin left in 300 feet", radius under 50 m or a hairpin) once, inside 250 m. Gentle sweepers are never called.

- 2026-12-13 Home keeps Loop green and adds a dice icon and Surprise beside it. Four labeled controls fit one row at 320 px.
- 2026-12-13 Surprise gives the usual loop summary a road name, a live return estimate and one nearby photo stop. Another rolls a new direction, and the original save, share and comparison controls stay in reach.
- 2026-12-13 A finished recording gets a solid poster with a plum trace on contours, town and date, measured stats and a small motorcycle beside the wordmark. Its 4:5 picture follows the active theme.
- 2026-12-13 Each Ridden row offers Recap. A dialog gives the poster the width of the phone and Done returns to the same list.
- 2026-12-13 Last gas before a dry stretch: when the next station is within 15 mi and nothing follows it for 40+ mi
  (or to the finish), the ride's fuel line says so before it is passed ("Last gas for 52 mi · Sunoco in 6 mi"),
  as a caution with Add gas stop when the range will not cover it or is unknown, informational when it will.
  An unmeasured stretch (no station after, no known finish) stays the plain next-station line.
- 2026-12-13 Route thumbnails: Night images use Mapbox's quiet dark style (greys, towns still labelled) instead of
  the navigation style's bright teal highways, the ride is drawn bolder (8 px casing, 4 px line), and the "Near you
  today" cards ask for the image at the shape they show (about 2.15:1) so the route is never cropped off.

- 2026-12-13 Surprise polish from a live ride test: an unnamed surprise loop is called "West loop" (not "Head west and
  back", which read as an out-and-back), and the sunset margin reads in hours ("6 h 30 min before sunset").

- 2026-12-13 Proactive break on the ride (owner: "proactive stops"): under the gas line, one calm line when it is
  time — "Lunch · Jim's Diner in 6 mi" (11:15-13:45, after 45 min out) or "2 h riding · Wawa in 4 mi for a break"
  (after 110 min, coffee first) — from food and coffee already prefetched along the route, 0.5-15 mi ahead, never
  within 12 mi of the finish. Add stop, or Not now (retires that place). Same row style as gas.
- 2026-12-13 Street photos on place cards (MAP-EXPERIENCE-NEXT §16): up to four nearest Mapillary photos as a
  sideways strip under the search card's actions ("Here · Jun 2025", "200 ft away"), and on a ride place card that
  has no source photo. Tap opens Mapillary to look around. Credit line "© Mapillary contributors". Hidden entirely
  until MAPILLARY_ACCESS_TOKEN is set on the server, and when nothing is near: never an empty frame.
- 2026-12-13 "What the road looks like" on a planned ride: under the ride's conditions, one street photo each at the
  middle of the longest gravel or dirt stretch (400 m+), the tightest real bend (turning over 40 m+, never a
  crossroads, not in the first or last 300 m) and halfway, at most three, 1 km apart, labelled "Gravel · 12 mi in".
  Only photos within 40 m of the spot count. Same strip and credit as place cards; nothing drawn without photos.
  Live QA fix: a bend is offered only away from the engine's turn instructions (60 m, as the ride's curve callouts),
  never without them: a city loop's two right turns a block apart had read "Hairpin" on a traffic-light photo.

- 2026-12-13 Rider layout redesign. The home map has one search bar and a floating launch bar.
  Full map folds the phone sheet to Show ride and clears both desktop panels. The preview pairs duration and distance, then
  gives road facts the full width. Compare shows measured curve and unpaved mileage when available.
  Explore and My rides use separate route cards. Shape previews mark the first point and carry
  the same decorative contour texture as the page. Ride overview leaves room for the controls.

- 2026-12-13 Full map returns focus to its opener without scrolling the sheet.
  The road-spot confirmation sits below the turn card so Undo stays tappable without covering the maneuver.

- 2026-12-13 Field Atlas identity (owner approved changing the look): warm chart paper,
  dark slate, copper for action, tighter instrument-style controls, and at least 7:1
  between the maneuver/action fill and its label. This supersedes the previous green
  action palette, chrome tint and corner radii where they conflict with the live tokens.
  The chosen route stays plum, separate from the action and alternative lines.
  Day/Night, route evidence, safe areas and touch-size rules remain.
  Ride lists and comparisons use a shared distance-then-time line. Saved rides lead
  with ride facts, not the date; the empty library leads back to planning, not importing.

- 2026-12-13 Mobile Compare puts the tradeoff next to the choice: added time, measured
  road miles, and the change from the same fastest route used for the ETA. Name the
  baseline; never infer it from a rounded zero-minute tie. No unpaved-mile delta with
  incomplete surface coverage. Keep total miles and unmeasured coverage visible.
  Compare also opens Full map without dropping the selected option or comparison state.

- 2026-12-13 Map-first phone home (owner's marked iPhone screenshot): no permanent
  nearby chip strip, four-mode dock, or bottom nav on the map. Nearby opens a stop
  chooser; Layers stays on the map. Plan a loop is the direct thumb action.
  Ride options opens a temporary chooser for Free Ride, Record, and Surprise.
  Explore and My rides live in the map menu; stay visible on their own screens.
  Existing tablet, landscape and desktop layouts, and the route/ride engine, stay put.

- 2026-12-13 Nearby on the phone is for stops, not map layers. A place
  opened from results has an explicit Back to results, which restores the
  list, the previous map area, and focus on the place just inspected.
  Closing still clears the search. Opening a single destination still goes
  straight to its place card without inventing a results screen. Ride options
  leads with Free Ride and labels what each mode does.

- 2026-12-13 Search is the phone front door. The idle map has one small Ride options
  button just under search; no permanent Loop or launch tray at the bottom.
  Loop, Free Ride, Record, Surprise, and manual planning appear on demand.
  The existing planning grip, route sheets, and map controls remain.

- 2026-12-14 Phone rider journeys (owner approved): one settled search bar over the map;
  no idle planner sheet, even when a permitted GPS fix fills the start. Tapping Search reveals remembered places and the two distinct ways
  to ride without an address: choose a loop duration before planning, or start Free Ride. Nearby lives in this surface;
  typing replaces shortcuts with matches. Additional ride actions remain in a disclosure.
  Back from a direct search pick restores the query and the previous map area. Directions
  still previews the route and requires a separate Start; no changes to routing or navigation.

- 2026-12-14 Rider journey continuity (owner requested the full PWA pass): on an empty phone search, Explore rides and My rides open directly; typing still shows only matches. Explore keeps the list address and offset on Back, and puts the map handoff before editorial notes. Its action explains that it does not start navigation. Saving in Explore keeps the full published line, not a new routing request. My rides opens it in the same planner and shows a retryable error beside the affected ride. Recorded rides stay recaps. On the ride, known surface and bend warnings can share a line, separate from the actual turn instruction, without removing either.

- 2026-12-14 My rides on a phone is a compact list, not a gallery (owner): a 64px square
  map for bearings beside the name and the ride facts, ⋯ at the end, hairline between rows.
  It is a page off the map, not a tab: Back to map sits top-left, Menu top-right, the title
  and Import GPX under them, and the bottom tab bar is hidden there. Tablets keep their tabs.

- 2026-12-14 Compare reads as a trade (owner: the reason to pick OpenGravel is seeing what
  the extra minutes buy). Each option: name and total time on the first line; then the trade,
  signed like the time, "+1 min → +0.6 mi curves · +0.5 mi unpaved"; then quiet totals. The
  baseline row says "Time baseline". The "Selected … Compared with Fastest" sentence is for
  screen readers only; the tick and the baseline row carry it on screen.

- 2026-12-14 Rain already on the dirt: when a planned ride has at least half a mile unpaved, the conditions card adds one line from the last 48 hours of rain measured at the middle of its longest unpaved stretches (Open-Meteo, free). "Dirt likely greasy" (0.75 in or more), "may be soft in spots" (0.3 in), "damp from fresh rain" (within 6 h) sit outside the folded card in the warn ink with the evidence beside them; "should be dry" (only when every point was measured) and "unknown" stay inside. It never changes the route.
- 2026-12-14 Mud-season thaw: the same line reads the ground about 6 cm down over the last week. Frozen a day or more this week, last frozen within 3 days and above freezing now reads "Mud season: dirt thawing, expect soft ruts" in the warn ink, outside the folded card (it outranks soft and damp; a soaking still reads greasy, with the thaw added as evidence). All dirt still frozen reads "Dirt frozen · frost or ice possible" (or "wet spots may be ice" after a little rain) outside the card, glyph in warn ink; frozen after 0.3 in or more reads "Dirt frozen, wet spots likely ice" as a warning. "Should be dry" now also needs the ground measured.
- 2026-12-19 The ride screen always shows its way out (owner: "can't back out or exit
  routes"). An End button sits at the strip's left end: the Menu button's twin (✕ over the
  word End, surface-2, never red), so the strip reads End · speed · distance · arrival · Menu.
  It asks "End this ride?" (Save / Discard / Keep riding) and hides while that question is
  open; nothing ends on one tap. The Menu keeps its End ride row. On the planner, Start on a
  ride that is already being ridden says "Back to your ride" ("Resume" in the compact row):
  it goes back to that session rather than reading as a fresh start.
  With End and Menu on either side, a strip reading shrinks to fit its slot and never spills
  out of it ("105 km/h" on a 320 px phone, "10:42 PM" in the landscape column); it never grows
  past its normal size. A slot under 77 px shows the arrival as "10:42", and one under 65 px
  (320 px phones, small landscape phones) shows numbers without units; both are still spoken,
  and the caption names the reading. In landscape the strip lines up with the card past a
  left notch. Keyboard: the End question takes the focus to Keep riding and gives it back to End.
- 2026-12-22 Rider sweep. A label on a fill uses that fill's own ink: --og-on-primary on the
  primary fill, --og-surface on warn and danger, never --og-ink (the crash screen's "I'm OK" was
  1.8:1). A test checks every rule. The crash screen's Call 911 is the danger fill. No offer or
  suggestion card sits over the open ride menu. A rider who starts off the line reads "Head to the
  route · 100 ft" in the turn card. Offers over an hour read "3 h 53 min". On phones up to 360 px
  the ride menu's figures are two by two.
- 2026-12-22 A drawn route line keeps its true shape. The thumbnail, the ride's finish sketch and the
  ride card fit the line into their box with one scale, centred, never stretched to fill it; the
  My rides line box is square like its frame. When a map image cannot load, that line takes its
  place. A ride opened from My rides reads "Saved"; planning it again brings "Save" back. The
  phone's Stops button opens the sheet at the stop choices. The Emergency card's 911 button wears the
  danger fill and its ink, like the crash screen's (owner OK'd changing the frozen card).
- 2026-12-22 No signal after dark: a kept ride or downloaded area draws in night colours (spruce land,
  amber main roads), never the day map under a dimmer. Once a ride is saved, "Keep for no signal" sits
  under Start, Saved and Share. A new answer takes keyboard focus when the button that asked is gone.
- 2026-12-22 A loop whose full search is still running is titled "First look · still looking…", never a compare
  name. The end-of-ride screen says its numbers once, in the recap; My rides uses the same numbers and town.
- 2026-12-22 A ride just started from beside its route shows only "Head to the route · 200 ft". "New route from
  here" waits until the rider has been on the route, or is more than 500 m from it.
- 2026-12-22 The surface line gives an unknown stretch's distance like the others ("Unknown surface in 2 mi") and its
  length only once the rider is on it. A "Continue" with no road name is skipped when a real one follows.
- 2026-12-22 Stopped at the end of a ride, the arrival card carries one button: "Save ride" (or "End ride" when
  nothing was recorded). It never shows while the bike is still rolling.
- 2026-12-22 A page the phone drops while the rider is moving carries the ride on by itself; nobody hunts for Resume
  at speed. A ride the rider paused, a parked bike, or one left over 10 minutes ago still waits for Resume. A paused
  ride always says "Ride paused" with Resume, never "Waiting for a GPS fix": the pause is what stopped the GPS.
- 2026-12-22 An imported GPX and a ready-made ride get real turns, matched to the line by the router. Where the router
  knows no road there, the card says "Continue on the line on the map"; it never makes up a turn.
- 2026-12-22 An imported GPX and a ready-made ride show the surface strip, curves and dirt miles of their own line. A
  stretch the router cannot follow is Unknown. Once measured, the words and the strip always say the same figure.
- 2026-12-22 On a phone the red weather pill names the hazard in one word ("Flood"), never a cut-off "Flood W…". The
  panel it opens says the alert in full.
- 2026-12-22 A ride whose closures were never looked up says "Closures not checked for this ride", not "Couldn't check
  closures right now": nothing failed, nobody asked. (New laptop pictures for the three planned-ride screens.)
- 2026-12-23 — "Where to?" sits on the map beside the locate button on the new home, in reach of a thumb,
  and opens a full screen of answers: the field, six kinds of stop (gas, food, coffee, overlooks, camping,
  moto shops), then places a line apart with their mark, their town and how far they are. It was two taps deep
  under "What kind of ride?". Before anything is typed or remembered, the six stops are the screen. The answers
  come from our own place index (`infra/places`), so they arrive while typing and don't depend on a provider.
  "End" and "Menu" on the ride bar use the app's face.
- 2026-12-23 The new Library is a list, not cards. The four tabs are the page's title (the bar already says Library),
  so search and chips start one row higher. Every ride, this weekend's included, is one row: its own purple line as
  large as the thumbnail fits, its name, one line of facts with gravel before curves, and miles over time on the right.
  Weekend rows add both days' weather in bold. No contour sheet behind these lists, and a ride listed as near is not
  listed again as a standout.
- 2026-12-23: a ride's Gas section says the longest dry stretch in bold, then the first pump, the bike's range and
  that hours were not checked. It never says "you're fine". Facts that wrap carry no dot at the end of a line.
- 2026-12-23: the ride map's search button opens "Stops ahead" alone, already answered with gas, and Close goes back
  to the map. It used to open the whole ride menu with the answer below the fold.
- 2026-12-23: where we make no loops, the home says "No loops here yet" and lists the best three library day rides
  within 40 miles (else the nearest), with "More in the Library". It never offers "Try again" there.

- 2026-12-23: a Library ride's page is the home's panel, not a card in a panel. The outline goes (the map beside it draws the
  line); the heading is the name, the source's rating, the kind of ride and the numbers. Under it, in the home's order: climbs,
  weather, the road, gas, then what the ride is like. Bookkeeping text ("BBR 4.5/5; 38 mi measured from the track") is read as facts.
- 2026-12-23: the home's first map, before we know where the rider is, shows the region's best Library rides as real lines
  (paved in route plum, gravel in trail brown), spread out and at most two to a corner; a tap opens the ride. It never shows
  an empty road map with a grey box. On a wide screen the panel is only as tall as what it says.
- 2026-12-23: the iPhone app opens on the app icon's green with our own mark, in day and night, and that picture stays until the
  page has painted. No white screen, no second splash, and no moment of the other home on the way in.
- 2026-12-23: the home's loops leave from where the rider is now. Last time's loops show at once, and if the phone is more than
  3 miles from where they start (and may already say so), new ones replace them. A start the rider picked is never moved.
- 2026-12-23: a discarded ride ends on one "Done", back to the map, and never says a recording was kept.
- 2026-12-23 The redesigned ride's turn card names the road alone near a plain turn too: the arrow already says left or
  right, and "Turn left onto" pushed long names to four lines. A roundabout exit and a U-turn keep their words, and
  screen readers and the voice still get the whole instruction.
- 2026-12-23: finding a stop mid-ride starts with the search box, then one row (Gas, Food, Coffee, Lodging), then one list:
  gas until the rider asks for something else. The box used to sit under six stations, with its answers off the screen.
- 2026-12-23: the redesigned turn card writes road names as signs do ("South Delaware Dr"), and names the next surface
  only within 5 miles.
- 2026-12-23: a followed track starts from its own page with one tap, like every other ride. Its age and "not checked
  against today's roads" stand right under Start; the stop on the home in between never said so. While the home hands
  the ride over it wears the ride screen's opening, not its own card.
- 2026-12-23: **One message on the way to a far start, and one Resume.** While the way to the start is found the ride card says only that, and distance left and arrival show a dash: the ride's own length and finish time are not true from 40 mi away. After that the note reads "48 mi to the start", which no longer argues with "Head to the route · 150 ft". Resume on the home carries the ride on; the ride screen does not ask for it again.
- 2026-12-23: **The sheet answers the finger like Google Maps, on both homes.** A tap that slips up to 12px is still a tap. A tap on bare map lowers the sheet, from half and from full. Pulling down from the top of the full sheet brings it down; anywhere else in it scrolls. Below full the details always start from their top, so Start and the numbers are never scrolled away. The lowered sheet stands its 96px above the iPhone's home bar: before, the bar ate a third of it and cut the ride time and Start in half.
- 2026-12-23: the redesigned home does everything the old one's map did. A finger held on the map offers "Ride here", "Add as a
  stop" and "Loops from here"; a stop joins the ride where it falls along the line. On a phone Layers stands under the thumb, over
  Locate, and the compass shows only while the map is turned; a laptop also gets zoom, 3D and the flyover. Ramps are never a
  ride's name.
- 2026-12-23: **The redesign is what everyone opens** (owner's yes, 2026-12-23). The server draws it, so nothing old flashes by. The
  look before it stays one switch away (Settings > New look, or `/?ui=classic`), is remembered, and still draws hikes and
  "Change stops or draw". It goes for good once riders have stopped choosing it.
- 2026-12-23: the redesign opens with no layers on: its own rides are the map's content, and the twisty-road heat put red spots all
  over it. Layers a rider turned on stay on.
- 2026-12-23: the home shows the weather where the ride starts, beside "Where to?": temperature and the next thing to know, red when
  there is an official warning. A tap opens the next hours. It was only in the details before.
- 2026-12-23: **Twisty roads are lines with names, not heat.** The old catalogue rated any curved line, so housing estates glowed red.
  The new one keeps paved through roads whose bends keep coming, drawn under the ride, thicker for more bends, each named once at its
  middle. A tap opens its card, beside the ride panel on wide screens, and "Ride this road" plans the same loops through it.
- 2026-12-23: **"Where to?" answers a rider with no place in mind.** Under the kinds of stop, up to four good roads the ride has the time
  to reach, each drawn as it bends, with its miles and how far off it is; one tap puts it in the ride. Gone at the first letter typed.
  A road in the ride is one pin and one row, not a pin at each end.
  Typed words also find ready-made rides by that name: under the places, or over them when the words name a road ("rt 611").
- 2026-12-23: a trip to a place is titled by the place ("New Hope"), and the road that sets each way apart comes first in the line under it ("Via River Rd"). A held spot on the map is
  marked while its menu is open, so "Ride here" has a here.

- 2026-12-23 Every ride on the home has an X beside its name (owner: "no way to x out and go back to original screen").
  It leaves the plain map around the rider, and "Go back to …" undoes it. It also stops a search still running.
- 2026-12-23 A re-plan while riding keeps the street view. It never shows the whole ride from above: on a missed turn
  the next street matters. A map the rider is holding is left alone. "Back on your ride in" counts to the first metre
  shared with the ride, and a first turn within 200 m is said before the road the line starts on.
- 2026-12-23 "Some gravel" shows some gravel (owner's screenshot: "All paved" for that ask). One search lane heads where
  the gravel is, tours of the known gravel roads are looked for beside it, and the ride with the most of it, up to a
  quarter, leads unless the pick already has half as much. In 12 towns the lead had a mile or more in 3 before and
  10 after, five miles or more in 6. A Curvy rider's pick stays the bends.
- 2026-12-23 Asking again takes the next-best ways and other gravel roads, not a random direction.
- 2026-12-23 A word for a kind of place ("pizza", "diner", "pharmacy", "covered bridge") lists the nearest of it, by type
  or name. Results that share a name start with their street, the one thing that tells them apart.
- 2026-12-23 The Start button says when the ride is over: "Home ~10:50 PM" for a loop, "Arrive 8:36 PM" for a trip. Only for
  a ride that leaves now from here; it takes no extra room.
- 2026-12-23 A held spot says where it is: its name and how far away, above what can be done there. A town, park or business
  name tapped on the map opens the same menu, and so does the ride's own line held. A spot nobody can name reads "This spot".
- 2026-12-23 A ride keeps its shape when its stops or its time change: the same roads with the stop worked in stand first, and
  other rides through the stop stand beside it. Taking the stop off gives the ride back.
- 2026-12-23 Before the first rides land the map stands at riding distance around the rider, not on their street.
- 2026-12-23 With a ride on the map, "Where to?" asks one thing first: a new trip, or a stop on this ride. A stop is looked
  for along the ride and each place says its mile. New trip stays the default; "Add a stop" in the details opens on the other.
- 2026-12-23 The Library opens on rides near where this phone last was, or last planned from. When nobody knows, it asks
  first, with the states under it; the country's best rides come after and are called that. A day's ride goes before a
  seven-hour one.
- 2026-12-23 A ready-made ride is held against today's closures, road work and roads shut to motorcycles when its page
  opens. What can stop the ride stands under Start, in the warning colour and with its mile; the rest is under "The road".
  Nobody could tell stays "not checked", never clear.
- 2026-12-24 Rides stay off toll roads until the rider says otherwise. When that costs a trip five miles and ten minutes or
  more, the sheet names the toll road, says the miles, and takes it with one tap; the same tap takes it off again.

- 2026-12-24 Settings is rows, not cards: a plain heading and rows a hairline apart, like the Library, on a plain page (no
  contour sheet). Map style joins Day / Night under Display as the same segmented control, feedback is a row that opens
  its form, and there is no row for a unit that can't be changed.

- 2026-12-24 Free Ride answers three questions at a glance and stays out of the way: which good road is next (one line and
  one button in the top header, never over the rider's arrow), what is around (the map stands two levels further back, rated
  roads lit and tappable with "Ride this road"), and how far is home (a small pill, bottom left, that takes you there). An
  offer nobody asked for goes when the rider sets off without it.
- 2026-12-24 "Draw a route" hands the rider the pen on a blank map. On a phone only the map and Undo, Clear, Cancel,
  Done (at the thumb) are on screen; one finger draws, two move the map. Done comes home with the ride, which starts
  where the line starts; Cancel brings back the ride that was there. The line is read as loosely as it was drawn: a
  finger on a zoomed-out map means the roads near it, not the side streets under it. The bar reads the miles and time.
- 2026-12-24 The phone's Back closes the topmost thing over the map (search, ride question, share, details, the
  Library's filters) and leaves the page only when nothing is open. On a trip, a kind of stop (Gas, Food) is offered as
  a stop on the way; on a loop the home suggested it is still somewhere to go. The Library leads with rides within a
  morning's reach before better ones farther off, and its map opens on the rider's region when it holds rides.
  "Draw a route" opens where the rider moved the map.
- 2026-12-24 Riding a track back, the card shows an arrow, the miles left on the track and "Follow the track to Start";
  off it, which side it is on. Never a compass bearing. "Back the way I came" drops the ride the rider is on, so on a
  guided ride it takes a second tap that says so.
- 2026-12-24 Stopped within 40 m of the end, the card says "You made it" with the miles and moving time just ridden and
  one button, Save ride. No last turn, no "then" line: the ride is over.
- 2026-12-24 A finished ride is named after what it was: the Library ride's own name, "Souderton Rd loop", or "Hatboro to
  Doylestown". The start town alone names only a short ride. On the new look the finish card has one way out, the X.
- 2026-12-24 A ridden ride can be ridden again: "Ride again" under its row puts its own trace on the map, with turns.
  The row itself still opens the recap, so on the new look the separate Recap button is gone.
- 2026-12-24 The recap card and its shared picture show the real map under the ride, with its credit on it. The invented
  contour lines are gone; with no signal the line stands on plain paper. Mapbox is asked for the area, never the line.
- 2026-12-24 Ridden is read by month: this year's miles, rides and hours first, then each month with its own total. "Ride
  again" is a plain plum text button, so a row stays one row.
- 2026-12-24: **Start asks before a closed road.** A ready-made ride (Library, saved, GPX) is held against closures and access rules before it starts. Clear: Start goes straight through. Closed or off-limits: one small sheet names each road by its mile and leads with "Go around", the checked detour and what it adds; "Start anyway" and "Not now" stay quieter. No answer within 7 s says "Roads not checked", never clear. The line under Start names every stop, bans included.
- 2026-12-24: **Off the route, the screen says where the route is, never which way to turn.** A needle in a dotted ring ("Route is behind you", with the distance) replaces the turn arrow and "Turn around": only the router knows a road that goes back. A ride drawn to double back keeps its own "The route turns back". The same needle stands beside "Head to the route" at the start.
- 2026-12-24: **Three rides, one glance.** Cards and lines carry the same letter and time. A card says its time, the one thing the rider asked for (miles unpaved, or miles of bends), the miles nobody measured, and the road as a strip; the most of what was asked for is bold. Rides and their lines swap together, "Checking more roads" is a spinner and one quiet card, and a ride being touched is never swapped out.
- 2026-12-24: **An unknown surface is never rounded away.** Any unknown metre is said on the card, the heading, the details, the saved ride, and dashed on the map. "Gravel" is only said of gravel; the rest is "unpaved". No gravel at all says so, with one measured offer from a longer ride. Weather stands above the elevation chart, and a flood watch is called a watch.
- 2026-12-24: **Turning the phone re-frames the rides**, unless the rider had moved the map. Half open, the rides end above the search row, not behind it.
- 2026-12-24: **Back by a time.** The question takes a time to be back (or sunset) instead of a length, with stops and spare minutes said apart. Each ride then says what is left over ("24 min spare", amber when it eats the spare or is late) from its own seconds; "+15 min stop" and the clock moving on are arithmetic and never plan again. A ride with no known time says nothing. The question's button stays in reach however long the question gets.
- 2026-12-24: **What is kept is said.** A ride kept for no signal says "map, track and turns", or "map and track, no turns yet". Stopping it at any moment leaves nothing kept. A recording that cannot be ridden again says why on its own row, and the ride on the map stays.
- 2026-12-24: **Mint means kept.** Mint on the map is one thing, the road the rider asked to keep, and never by colour alone: a dot at each end, its name and its miles. One road at a time, in the row where the ride's own offers sit. Marking it plans nothing; every ride asked for afterwards goes along it, or says plainly that it cannot and offers to let it go.
- 2026-12-24: **The road ahead, once.** On the ride, one card says what needs deciding now (a road reported closed within 5 mi of it or of the turn around it; late for the time to be back, near an early way home), with one way to take and "Ride on". It never covers the map's middle, never comes back once passed over, and gives way to a critical alert and the open menu. Everything else is rows in the menu. A way is looked for before it is needed, so taking it needs no signal, and it says what it skips, what is unpaved and what nobody checked. "No way around" is only said by a router that looked.
- 2026-12-24: **The best miles, after the ride.** The finished ride's card marks its best stretch on its own line, a thicker line with a ring at each end, and one row opens it in the same card. There it is mint, because now it is held, and it has one main button, Build a ride around it, then Save and Share. A stretch is a road, not a ride: it has no start, no time and no speed, it can never be moved within 500 m of where the ride began or ended or of the rider's home, and whoever opens it gets loops from where they are. It is kept on the road itself, not on the wobble a phone recorded.

- 2026-12-24: **The empty map names its rides.** Each ready-made ride carries its name, miles and kind on its own line, at the spot nearest the rider that covers neither them nor another name. Nearest rides win; the rest come with the zoom. Gravel is a broken line and pavement a whole one, on the map and in the sentence that explains them, so colour is never the only sign.
- 2026-12-24: **A phone on its side has a side panel.** From 560 px wide and up to 500 px high the ride stands beside its map, at 56% of the width or 420 px, never over it. The panel scrolls as one, Start stays at its foot, and the zoom, 3D and flyover buttons go first where room is short. What was open before the turn is open again after it.
- 2026-12-24: **In the Library, Map stands in the head.** Nothing floats on the rides. Rides near each other share one forecast line above them. A ride whose roads were found closed says so in its row with the age of that check; a row without a warning was not necessarily checked, and never says its roads are open. Only a whole answer takes a warning back.
- 2026-12-24: **On a wide screen "Where to?" stands beside the ride question.** How long and what kind, or a place: two halves of one question, in one line.
- 2026-12-25: **Ride it the other way.** Every loop has a quiet row for it under its weather. It comes forward by itself only when the forecast or the low sun is clearly better the other way and the router has found the same roads can be ridden round that way. It gives both ways' numbers, says "less", never "dry", and says what it costs in minutes.
- 2026-12-25: **A ride the rider is holding on to is never improved on.** Turned round, given another time or a stop fewer, it leads; a gravelier or bendier ride found later stands beside it.
- 2026-12-25: **Having recorded a ride is not a wish for another one.** The planner's pick leads for every rider. How new the roads are is told beside it, and only decides once the rider asks for new or familiar roads.
- 2026-12-25: **New to you, by your own recordings.** Under "The road" a ride says how many of its miles are in none of the rides recorded on this phone, and how many recordings that goes by. Without a recording it says nothing: not knowing is not "new". Recordings are only ever read on the phone.
- 2026-12-25: **Familiar out, fresh back.** When three miles or more of the way home were ridden before, the rider can ask for another. The way out is not touched, the whole ride is routed again as one, gravel lost or gained is said beside it, and one tap brings the first way home back.
- 2026-12-25: **Three seconds, then the phone's own copy.** With one bar that never answers, the app opens from the phone after 3 seconds and draws the map kept with a ride after 5. The full map comes back by itself once the link answers twice in a row. A ride kept in another state never takes the place of a half drawn map.
- 2026-12-25: **"No signal" is about what gets through, not about the bar.** A phone that shows one bar and carries nothing says "No signal" within a minute, and takes it back at the first answer. A silent screen would read as "nothing to report".
- 2026-12-25: **A new route says when it leaves out a road you keep.** The notice names the road ("leaves out part of Skyline Drive"). It never asks a question while the bike moves.
- 2026-12-25: **"Hours not checked" stands beside any pump the ride is about to depend on.** Last gas and the stops around a dry stretch say it. Pumps in an ordinary list don't, or nobody would read it.
- 2026-12-25: **An offer keeps its word or takes itself back.** A ride turned round or brought home another way always has "Go back", to the very answer there was. When the planner cannot follow the checked line after the tap, the old ride returns by itself with one sentence. "It only goes this way" and "No better way home" are said only when the planner answered; otherwise there was no answer, with Try again.
- 2026-12-25: **What the offer costs is on the offer.** Surface that changes, unknown miles included, and a time to be back that it would miss. A new way home that would be late is not offered.
- 2026-12-25: **A road has a star and a "never".** Hold a finger on the ride's line, or open its roads under "The road". Each road stands once, by name and miles, and both buttons can be taken back where they were pressed. Marks live on this phone and in Settings, and go with "Delete all data".
- 2026-12-25: **"Never" shuts the road, not the country it runs through.** Rides, reroutes and ways around stay off it but may cross it, and may use the first mile from a place that is on it. The line already being ridden is never refused for it, and a rider who is off route always gets a way back, on that road if there is no other.
- 2026-12-25: **What was asked is not what is said.** Whether a ride stays off a road is measured on the ride. When some of it is still needed the card says how much, in the colour of a warning, and the pill stops claiming the road is gone. A closed gate the rider reported outranks a road they dislike.
- 2026-12-25: **Saved roads stand above good roads.** "Where to?" lists the rider's own first, nearest first. One tap makes loops along one, or puts it in the trip there is.
- 2026-12-25: **A finger that moves on was dragging.** The hold menu goes when the holding finger moves the map, so its mark never stands on the wrong place and the next swipe is not swallowed.
- 2026-12-25: **A kept ride knows its ways home.** "Keep for no signal" also stores the early ways home, so a ride started with no signal has them. They stand in only until the router has been asked today, and a closure check older than half a day says its age.
- 2026-12-25: **What needs signal is one line.** The ride's menu names it in a single plain row, not in three dead buttons.
- 2026-12-25: **The hold menu stands under the map, not on it.** On a phone it takes the foot of the screen, over the ride's own sheet, so the held spot stays in sight and a small phone shows every row without scrolling.
- 2026-12-25: **On the line is not the same as riding it.** A rider who goes back the way they came is told once, after 100 m, on the card and by voice: "Turn around". Still going back at 480 m, they mean it and get another way. Turned for home before the far end of an out-and-back road, they are simply on their way home.
- 2026-12-25: **No U-turns in traffic.** A ride that turns round in the road is sent round the block when that costs three minutes or less, and a corner overshot by a few hundred metres is cut off. A U-turn stays only at a stop, or where no other road goes there.
- 2026-12-26: **A far ride is a whole day.** Once a way there is picked, one more row offers the way back to here, and a single line says when they are at the start, done and back. The ways are drawn quieter than the ride. No way back is planned unless it is picked, and one that cannot be found never stops the ride (#533).
- 2026-12-26: **Say the ride.** The ride question opens with one line to type or dictate into ("2 hours, some gravel, back by 5"). It is read on the phone by plain rules and sets the very choices below it, so what was understood is seen and one tap fixes it. A stop is only a kind of place until the rider picks a real one. The mic opens the keyboard; the app records no sound (#534).
- 2026-12-26: "Add a stop" floats on a Library ride's map exactly where the home has "Where to?", and opens the same search on "Stop on this ride". The picked ways there and back stay with the ride.
- 2026-12-26: With a ride on the map the said line changes it ("shorter, more gravel, add coffee"); a stop alone keeps the ride. A saved ride keeps its ways there and back on this phone. They are never shared: the way there starts at the rider's door.
- 2026-12-26: The said line plans a whole trip ("take me to Hawk Mountain, the curvy way, lunch in Kempton"). A name only fills the place search; the rider picks the real place, then each stop in the order said. Said of the ride there is, only what was said changes, and the button reads "Change the ride" (#534).
- 2026-12-26: **Ask the ride.** In an app build that can listen, the ride's middle round button is a microphone (Stops stays in the Menu; a phone still has three buttons). It understands a few whole sentences on the phone itself: gas, food or any place, how far, next turn, head home, voice on or off. Anything that would move the route is a question first, on the road-news card and aloud, and only a yes does it (#534).
- 2026-12-26: The flag ("What stopped you?") shows only while the bike is stopped, so it sits above the ride's other round buttons. In the middle it pushed the microphone up at every light, and a tap meant for one hit the other.
- 2026-12-26: The ride Menu has "Skip <the next stop>" under Pause, only while a named stop is ahead, and "skip this stop" works out loud (asked back first). It says what it saved, or "same road" when the ride goes by the place anyway.
- 2026-12-26: "Draw a new route" in a ride's details opens a blank map with the pen in hand; Cancel brings the ride back. It used to share a row with "Change stops", which opened the older editing screen with drawing two menus deep.
- 2026-12-26: While riding, the arrow stands on the middle line of the screen (owner: "it's to the left"). The round buttons on the right no longer push it over; only a side column (a phone on its side) does. Arrow and map glide together from one GPS fix to the next and never stop in between. The arrow lies over the map, placed in the same frame the map moves, so it never shakes at highway speed. It keeps one height above the bottom controls: a taller card at the top does not push it down.
- 2026-12-26: With the pen in hand the map shows only the rider's own line and the roads found for it. Library rides nearby used to appear as thin white lines, unnamed, in the middle of a drawing.
- 2026-12-27: A ride you had stays yours until a drawing is Done. If the phone closes the app with the pen out, it reopens on that ride; it used to come back on a loop it picked itself.
- 2026-12-27: "Go back to …" can be put away (owner: "i should be able to swipe or easily get rid of that and keep moving"): an X, a swipe left, right or up, and after 12 seconds it goes by itself.
- 2026-12-27: Start takes no taps for its first 0.7 s. It comes up exactly where "Find rides near me" stood, and a tap meant for that one started a ride.
- 2026-12-27: A plain trip or loop nobody started comes back for a day, then the home opens on rides from here (owner: remembering is "sometimes ... too good"). "Go back to …" still has it. A ride with a name, a drawing, stops or a later leaving time always comes back.

- 2026-12-27: **The look before the redesign is gone**, with its switch and its addresses. "Change stops or draw" and hikes keep the
  planner, dressed as the rest. The place with every ride is the **Library** everywhere; "Explore" and "My rides" are no longer
  names a rider sees. "Done, show my ride" in the planner sits under the round buttons and leaves the map's own menus clear: it
  covered "Start here" and Layers.

- 2026-12-27: Holding any spot offers **What's here?**: whose land, weather, nearest stops, rivers, stories, animals, rock, tonight's sky and the road's crash record. Each row names its source, fills in by itself, and says when it couldn't be checked. New layers join the list below the ones riders already know: snow and lightning beside the rain radar, rock under Land and access, never pushing "3D terrain" or "Road work" down.
- 2026-12-27: **One road is yours now.** While riding, the next mile and a quarter is the bold line with arrows. What the ride does later is thin, pale and without arrows, under it, so a loop that crosses itself never shows two equal ways. Zoomed out it is one ride again. Close to a junction the card says "Go straight onto" in words; an arrow up beside a road name did not say what to do.
- 2026-12-27: **The coming hour, in one line.** Under the turn card the ride says at most two things about the next hour, the worst first: a storm warning, thunder, a road measured near freezing, rain or snow and when, strong gusts, deer hour, sunset. A road is "could be icy", never "icy" or "clear"; what nobody measured is not mentioned. Trouble is said aloud once per ride.
- 2026-12-28: **The ride map is the real ground.** Riding on the hosted map lays the aerial photo, toned to the hour, under the roads, with shaded hills and pale stone buildings; on an iPhone 16 Pro or later the hills stand up in 3D (Menu → Screen, "3D hills"). Service lanes and paths are not drawn: the photo has them, and in white they outshone the road being ridden. Names never sit half under the ride line.
- 2026-12-28: **The road says what is next.** A white arrow is painted through the next junction. A copper stripe runs along the outside of each tight bend ahead, doubled on a hairpin. Copper on the map means a tight bend and nothing else.
- 2026-12-28: **You are a bike, if you like.** The rider's mark is a blue dart or one of five bikes seen from behind; a bike leans as the road turns. Seen flat or from the side, the plain arrow stands in.
- 2026-12-28: **Speed stands with its limit, on the map.** That frees the strip: elevation, distance left, arrival. A swipe along it turns the page (speed, climb, tour); stopped, a tap changes one number. The stylesheet budget grew by 24 lines for these.
- 2026-12-28: A weather warning names its place ("Blizzard Warning: N. Virginia Blue Ridge"): the ridge can have a blizzard while the valley beside it has rain.
- 2026-12-28: **Road work ahead, said once.** The coming-hour line names the next road work reported on this ride from two miles out ("Road work in 1 mi", "Road work for 3 mi" inside it), after a storm and before cold, rain and wind. Reports close together are one job. It needs no signal. Where no state reports any, nothing is said: never "no road work".
- 2026-12-28: **Water across the road, said before the rider is in it.** The same line names the next mapped crossing from a mile out ("Water crossing in 0.5 mi"), ahead of road work, in red with "rivers are high" when the nearest gauge says so. Fords close together are one run, spoken once. It needs no signal once the ride has begun with one. A ride kept for no signal carries its crossings, so one begun in a dead zone is warned too, without a river level: a stored one would be old. It never says a crossing can be ridden.
- 2026-12-28: **Rails and steel, said before the tire is on them.** The coming-hour line names rails that cross the road at less than 45 degrees ("Angled tracks in 0.3 mi") and bridges with a bare steel deck ("Steel bridge in 0.3 mi") from half a mile out, after water and before road work, with "wet" when it is raining there. Tracks met squarely are not news. A street with tram rails is told once. Neither holds back the stop card. The ride's details list both by mile. A ride with none mapped is told nothing.
- 2026-12-28: **A warning comes before a nice stop.** The stop card stays off the map while the coming-hour line warns of a water crossing or anything in red; it shows once the warning is past.
- 2026-12-28: **The map only offers a stop known to be on or open, or one that keeps no hours.** An overlook, a waterfall, a state park, a battlefield or a monument says what it is ("4 mi · Overlook"), never that it is open, and has a card at most every thirty minutes: a parkway has one every mile. Once an overlook has had its card and ten minutes are gone, a place known to be open takes its turn, never while the Menu is open. On country roads most other places come without hours; those wait in the Menu, said as "Hours not known", behind any that are fit for the map.
- 2026-12-28: **The ride has a horizon.** With the hills up the camera sits low (74 degrees) on open road, so far ridges fade into a real sky with this hour's colours. With bends coming it rises to 66, so one bend never hides the next, and to 54 at a turn: the way on comes before the view. The ground near the rider is never hazy. The road being ridden is a brighter violet with a dark edge and a soft shadow; what comes later stays thin and pale. A flat map keeps its 60 degrees and its fade.
- 2026-12-28: **The sky is the real one.** While it rains or snows on the rider the ride's sky is cloud grey, the land loses colour and the far hills go into cloud sooner: no sunshine drawn over a storm. No drops or flakes: nothing moves that is not the road. An unknown sky keeps the hour's colours; the picture never claims dry.
- 2026-12-28: **The trees are the real ones** (owner: "my home doesn't really look like that, the trees are too big"). Each tree near the ride was measured from above (Meta and WRI's canopy height map): its own place, height and width. The USGS aerial photo gives each crown its colour, kept gentle, and each building the colour of its own roof. Where nothing was measured, nothing is drawn. No tree stands on the road being ridden, and the ride line is drawn over any tree in front of it.
- 2026-12-28: **Roads look like roads.** By day on a ride, pavement is asphalt grey between thin pale shoulders, gravel is tan, and a road whose surface the map does not say is a paler grey that claims neither. That goes for highways too; an amber edge says they are the big road. The ride line is the only saturated colour on the ground.
- 2026-12-28: **One sun.** With the hills up, their shading, the buildings and the trees are lit from where the sun is. Flat, the shading keeps its light from the upper left, or a hill reads as a hole. Buildings are timber, brick and stone tones by height, solid, never white boxes.
- 2026-12-28: **The ground is one picture.** One-way arrows, turning circles, crossings and gates are put away on standing hills: each cut the ground in two, and each cut cost another large picture of every tile. The route says which way.
- 2026-12-28: **Compare rides, Stops and Start sit on whole pixels.** Their text had a fractional line height, so it was drawn a pixel up or down from one visit to the next. Baselines re-recorded for it.
- 2026-12-28: **One nice stop ahead, quietly.** A glance card on the ride map (name, then "9 mi · On until 1 PM") for 25 seconds, once per place, at most one every ten minutes, only 1 to 15 miles out; a tap opens the menu, whose row keeps it with Add stop and Not now. Only what will be on or open on arrival, never spoken, never a popup. Every other card, the open menu, a near turn, a reroute, a gas warning and a break offer win. Unknown hours say so. A "Ride there" link from another site never replaces a plan: it offers one tap on the home map.
- 2026-12-28: **The lanes before a turn, on the turn card.** Where the map records painted arrows, the card shows each lane with the ride's own lit and the rest dim. It is one row, in the big card only. Shown only when it helps: no marks, no lane for this turn, or every lane good for it, and there is no row. Marks of the cross street and of the junction just passed are left out. A lane without a painted arrow stays blank, never a guess. It needs no signal once the ride has begun with one. The voice says it once, with the turn, half a mile out: "turn right onto Welsh Road. Use the right lane."
- 2026-12-28: **A turn is not told twice in a row.** One first met just over half a mile out is said once there, not again a hundred yards on; the last call before the turn always comes. Half a mile is "half a mile", not "0.5 miles".
- 2026-12-28: **Save, Share and Start labels sit on whole pixels** in the ride summary, as Compare rides does. Baselines re-recorded: those labels move one pixel, nothing else.
- 2026-12-28: **Houses look like houses, and nothing floats** (with Astra). A house beside the ride gets a pitched roof over each block of its outline, a wing's ridge run in under the main one, in the photo's own roof colour with paler walls; shops, halls and outlines the map cut in two keep a flat top. A house's walls stop where its roof begins, and a plain building the map says is taller than it is wide is drawn lower. Under every near tree and building lies a soft shade, leaning away from the sun, never on the ride line. The ride line is 12 / 15 px at zoom 16 / 17 so the asphalt shows beside it. No "THEN" row that only says to go straight on along the road already named.
- 2026-12-28: **Businesses and sights have names on the map** (owner: "I want more businesses and stuff labeled"; second look by Astra). This replaces "gas only" on a ride. Every named place the hosted map carries gets a coloured mark for its kind (gas blue, food orange, coffee brown, beds teal, repairs slate, shops steel, sights and views rose, parks and camps green) and its name; far out only what a rider turns off for, close up nearly everything, never car parks or nameless blocks. **A mark without its name is not drawn**; only gas may stand alone. A charger is never shown as gas and a car dealer never as a repair shop. In the last 220 m (or 9 seconds) before a turn the shops fade and the stops stay. Road names, the ride line and the turn always win.
- 2026-12-28: **The road reads before the picture.** On the ride map street names are ink on a pale edge (pale on dark at night), creeks and rivers are drawn over the photo with their names, the photo is a little quieter, and the later part of the ride is half as wide as the part being ridden. A track whose surface nobody recorded is grey, not tan: a track is not proof of dirt.
- 2026-12-28: **The riding area names its own places.** Inside the area our place file covers, shops, food, gas and beds come from that file (the hosted map knows few of them from far out); parks, sights, hospitals and schools stay the hosted map's. If our list does not answer, the hosted names come back. No rental homes.
- 2026-12-28: **Buildings have faces** (owner: "even better detail"; with Astra). A building beside the ride gets floors, windows and doors sized in metres, with brick, siding or stone tones from the photo; shops glaze the side facing the road, offices get window bands, barns stay bare. All drawn by rule on the real outline: never a photo, never a sign or a brand we do not know, and no promise that a window is where it is drawn. After dark only shops and offices have light in some windows, and that light never means open.
- 2026-12-28: **Only what a rider stops for has a name on the map** (owner: "dial back all businesses... food, drink, parks... make it expansive, but I don't need to see elementary schools"). Food, coffee, ice cream, bars, breweries, wineries, gas, groceries, farm markets, motorcycle shops, beds, camping, parks, overlooks, waterfalls, covered bridges, museums, historic sites, restrooms and hospitals. Never schools, churches, offices, clinics, salons, banks, gyms or car shops: search still finds them. This replaces the wider list above.
- 2026-12-28: **The voice talks like a person, and in one place** (owner: "higher quality, more natural and useful"). On our ride screen in the iPhone app the turns are read by our own words, not Ferrostar's fixed ones, which take over only while the phone is locked or another app is in front. "In a quarter mile", "Route 23", "then turn right onto Hill Road", "Stay on Ridge Road for 12 miles"; the last call comes 8 seconds before the turn at any speed. The best Premium or Enhanced voice on the phone is used by itself; Menu, Sound, Voice picks another and plays it.
- 2026-12-28: **No sun warning under cloud** (owner: "it warned me despite totally overcast"). Said only when the forecast for that place and minute has the sky open and dry; no answer means no warning. The planner drops the line under an overcast sky.
- 2026-12-28: **Anything beside the turn can be put away.** Menu, Screen, Show or hide: weather, storms, road work and water, stops, lanes, surface, speed, limit. What is hidden is not said either. Turns, "turn around" and crash checks are not on the list.
- 2026-12-28: The map shows as soon as the map underneath is drawn. Satellite season pictures, terrain and overlays arrive on top of it and never hold the "Loading map…" card up.
- 2026-12-28: **The ride camera looks at the road, not at the compass** (with Astra). It reads the next eight seconds of the rider's own line: turns up to 18 degrees toward a bend, steps aside for its exit, comes up over a junction and takes four seconds to go back down. It uses the same distance the turn card shows. On a slope the arrow is brought back to its place instead of sliding under the bottom strip.
- 2026-12-28: **Woods keep the time of year.** Bare grey-brown crowns and leaf litter in winter, evergreens green, colour in autumn; worked out from date, latitude and height for the Mid-Atlantic only. It never draws snow: a date is not a snow report.
- 2026-12-28: **One light for the whole ground.** Day chosen after dark is a readable, cool day map, not half night; golden hour is less orange; night valleys are no longer black.
- 2026-12-28: **Only the stretch being ridden looks like a road to follow.** Replaced 2026-12-29.
- 2026-12-29: **The whole route stays purple and edged, as far as it can be seen.** The part past the next stretch is the same width in a deeper shade: thin and grey it read as the route ending, and identical it hid which way to go at a crossing. The next stretch ends before the line comes back to a place it has been.
- 2026-12-29: **The road is drawn as it is** (owner, over a Google Maps screenshot: "we need to beat out Google with the detail"). On the ride: the road's real width and lanes, lane paint, turn arrows, marked crossings, traffic lights and stop signs, from OpenStreetMap. Paint only where lanes are recorded (on a minor road, the pavement or the paint too); asphalt only where the surface is; a zebra only where the crossing is recorded as marked. Dusk stays a map you can read, and the sun's orange is only a touch on the buildings.
- 2026-12-29: On a ride, street names follow the street while their letters stay upright against the tilted ground. The small arrows stand farther apart so the white turn arrow stands out. When stopped at a junction the camera holds the incoming heading. On a loop it uses the rider's matched pass through a crossing.
- 2026-12-29: Home lets riders switch between all ready-made rides, road rides and gravel rides. A phone shows mileage and ride type at regional scale, then names as you zoom in. Two planned options show their outlines beside the numbers. The surface strip still shows unknown sections. Ride mode leaves off street names that would curl too sharply around a bend.

## Open proposals

(none)
- 2026-12-29 **Rides are told apart at a glance** (owner: "redesign it all", full say on buttons). Each ride card carries the loop's own drawing and one line that sets it apart; "paved" is left off when every ride is paved (unknown miles still show). A common street name (Main, Church) does not name a ride when a more telling road is there. "No mapped gravel" stands above the cards.
- 2026-12-29 **The ride menu's actions are glove tiles**, two across, End ride on its own row. Calm weather leaves the map after 30 seconds; warnings stay.
- 2026-12-30 **Home and ride screens redrawn by Astra** (owner: "call in astra to help you do the designs"). Home: the question on two lines at the top left; Library, Where to? and Settings in one bar; each loop labelled with letter, time and miles; the panel leads with the chosen ride, keeps a slim A/B/C row (map labels can hide each other), shows its hills over what is known of its surface, and puts Start under the right thumb with two corners cut. Ride: the turn sign is pale by day and slate by night with a slanted edge; the map's buttons are one stack; the menu is a drawer from the right with 911 pinned on top. This replaces the slate-in-both-themes turn card (12-22) and the glove tiles (12-29).
- 2026-12-30 **Owner, on the new ride screen:** speed stays at the left. Any of the three readouts can be tapped and swapped, moving or not (a picker left alone closes after 12 s). End can be swiped up off the bar; "End ride" stays in the menu and End is back next ride. The weather line leaves after 30 s, whatever it says, and returns when there is news.
- 2026-12-31 **Rider layouts.** Home names destination search and Library. Compare time and miles together in each route button. Keep conditions, warnings and the elevation strip above the action row. Where to shows all six stop categories before typing. Library leads with rides and offers a direct path to a searchable state directory. Settings links to each main group.
- 2027-01-02: **Rides are compared line by line.** With the panel up, and on a wide screen, each ride is a full-width row: time and miles, then what sets it apart, with its drawing at the right clear of the words and its road underneath. Three narrow columns put the drawing on top of the words. At rest they stay three small buttons. A ride that stands alone shows only its road there: its numbers lead the panel already.
- 2027-01-02: **Bends where motorcycles crashed again and again are named** (three or more police reports within one set of bends, PennDOT 2018 to 2025): one line in the ride's details and "Crash bends in 0.4 mi" with the other road warnings, about one per 300 miles. It gives the count, the years and the source, and nothing is said of bends without reports or outside Pennsylvania.
- 2027-01-02: **Sleek glass** (owner: "a sleek glass theme with rounded corners, not blocky"). Cool slate replaces the
  cream. Chrome over the map is 66% glass with a 28px blur, the ride panel 74%, with a bright rim. Outlines become soft
  wells, a chosen option is a solid fill, buttons are pills, and the cut-corner Start and slanted turn sign are gone.
  This replaces the 1.5px ring (2026-11-10) and the corners of 2026-12-30. Three things stay solid on purpose:
  anything along the bottom edge that is not the ride panel (2026-10-27), question sheets over a dimmed map, where glass
  goes muddy, and everything on the ride screen, which is read at a glance in sun. Night maps without Mapbox show
  woods from the first zoom. Take screenshots with reduced transparency off: the Mac has it on and hides the glass.
- 2027-01-02: **A longer ride is offered, never taken for granted.** Asked for dirt or bends, a trip whose good roads need
  more than the usual extra time came back as the plain quickest way and said nothing. One line above Start now says what
  the longer ride has and costs ("11 mi of dirt road if you ride 39 min longer") with "Take it"; once taken, "Shorter" gives
  the time back. It is only said of a ride that was found and passed every check, and the next trip starts at the usual limit.
- 2027-01-02: **Sideways, a ride sheet stands beside the turn card.** On a phone on its side the menu and End ride opened
  under the turn card, with Save, Emergency and the close button out of reach. Every ride sheet is now a full-height drawer
  from the right. Rides near each other say their shared weather once, with the spread of highs ("Sun dry, 37 to 41°").
- 2027-01-02 **The ride menu is a rounded card, as wide as the turn card.** It was a 356 px drawer against the right edge: on a
  full-size iPhone that left a sliver of map and half the speed dial showing beside it. Upright it now has the same side gaps as
  Stops ahead and the turn card; sideways it stays a drawer. Found in iPhone Safari, not in Chrome at 390.

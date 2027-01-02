# OpenGravel master plan: 90 days, 2026-11-10 to 2027-02-08

Checked against `origin/main` at `536bee5` (#204, one newer than the brief's #203), the live site and the production box, on 2026-11-10. Winter is the off-season in Pennsylvania, so the target is simple: be ready for the first warm weekend of spring.

## 1. Verdict: keep the angle, sharpen it, and stop adding things

**Keep:** motorcycle gravel and back-road riders, free and open. **Sharpen to one sentence:** *the best way to find and ride a gravel or twisty loop in the Mid-Atlantic, and trust it.*

Three changes to the proposed angle:

1. **The real problem is breadth, not missing features.** The app already has more features than Calimoto. On 2026-10-28 alone 20+ PRs merged, and the product grew a whole hiking mode (27,594 trails, its own router) which is exactly the Gaia/AllTrails fight the angle says to avoid. Nothing in the core promise is proven yet. For 90 days: freeze everything outside the core loop and go deep.
2. **Offline is core, not nice-to-have, but only for the ride you are on.** Gravel is where the signal isn't. An app that goes blank in a state forest loses the rider's trust for good. Do not build region downloads or offline planning; build "this ride works in airplane mode".
3. **Rider reports come last and stay tiny.** Crowd reports need a crowd, and today there is roughly one rider. Official closures and seasonal gates are already built and switched on (Game Commission, DCNR, NJ wildlife areas, Forest Service, work zones). Prove those, then add a one-tap personal report that changes *your own* next route.

**"Excellent" means these five bars. All are measured by running something.**

| Bar | Pass when |
|---|---|
| Routes | On 20 real rides, OpenGravel beats the fastest-route baseline on 16 or more, with **zero** trust failures (private, gated, closed, too rough for the bike, dead-end spur, U-turn) |
| Ride screen | 10 recorded rides replayed through the simulator: every turn announced in time, no false "off route", reroute within 10 s, map is at least 80% of the screen, controls at least 56 px |
| Dead zone | Plan a ride, save it, switch to airplane mode, finish the ride with map and turn prompts, in Safari and in the iPhone app |
| Free and fast | First route on screen in 5 s (75th percentile); $0 a month in third-party bills on the default setup; no account |
| Real ride | Installed from TestFlight; the owner plans on the laptop, rides it on the bars, and answers a 5-question ride-day form with no "had to stop and fiddle" |

## 2. Honest audit

**Works today (verified):**
- *(Update 2026-12-24: the live router covers the Mid-Atlantic, box `-80.73,38.20` to `-70.55,42.94`; see milestone 13.)* Production is live on `536bee5`, health OK, both routers up. Coverage is Pennsylvania plus New Jersey only (router box `-80.59,38.78` to `-73.91,42.28`).
- Planner with four ride styles, loops, dirt loops (on in production), draw-a-route, avoid areas, GPX in/out, share links, 112 real rider routes in Explore (`data/catalog/routes.json.gz`).
- Web ride screen with turn cards, voice, reroute, recording, screen kept awake (`src/ui/ride/RideFocus.tsx`, `src/application/ride-session/`).
- "Will my bike make it" has a real base: a garage with per-bike gravel and rough-track limits, enforced as a hard rule (`src/application/planner/rider-road-eligibility.ts`).
- Closures and seasonal gates from five official sources, on in production (`src/server/planning/road-authority.ts`).
- Gates: CI on GitHub is green on main (lint, types, 6,434 unit tests, 185 architecture tests, build). Deploy script smoke-tests and rolls back by itself (`infra/deploy/release.sh`). Design rules are locked in `DESIGN.md` with one token file.

**Half-built (code exists, rider gets little or nothing):**
- **Routing quality is unproven.** The last full benchmark (`docs/vnext/research/ride-formula-benchmark-2026-10-04.md`) was 5 wins, 7 losses, 16 ties, and several "gravel" A-to-B trips came back with 0% dirt. Later fixes helped loops. Three routing experiments still run in "shadow" or off in production (ride formula, fun generators, atlas generators). The better road graph (`graph-schema-v2`) is a design doc only.
- **Offline.** An in-browser offline router, region packs and tests exist (`src/domain/offline/`, `src/infrastructure/offline/`), but production health reports offline regions as **missing**. Nobody can download anything.
- **iPhone app.** A Capacitor shell that loads the website, plus a native navigation package and a lock-screen Live Activity. Signed with a free Personal Team and re-signed every 6 hours, so **TestFlight is impossible until the owner joins the paid Apple Developer Program**. The Live Activity has never been seen on a real phone. Offline inside the shell is probably broken (`apps/ios/capacitor.config.ts` has app-bound domains off, which iOS needs for the offline shell). Device acceptance issues #9, #10, #11 have been open since September.
- **Rider reports.** Storage and moderation exist (`src/server/contributions/`), but there is no report button on the ride screen and reports do not affect routing.
- **Proof tooling.** No GPX ride simulator (only a fixed-speed walker, `src/infrastructure/ride/fixture-position-source.ts`). No screenshot baselines (zero `toHaveScreenshot`), so CSS can still drift. The nightly "acceptance" workflow has failed 40 runs in a row at its first step. Browser tests show 14 of 138 timing out on busy machines.

*(Update 2026-12-25: the owner lifted every freeze below: "There should be no freezes." Kept as history.)*

**Dead weight: freeze now (keep running, no new work, bug fixes only if they break the build):**
- Hiking mode and trail catalog (about 50 files plus a second router on a production box whose swap is 96% full).
- Spotify, traffic cameras, AI "Ask" and the Jev judges, wind arrows, sun lighting, long-trip, live follow, emergency card.
- The native SwiftUI rewrite plan and its 51-card board (PR #97), CarPlay (#46), PRs #98, #99, #165: close them.
- The 26-mission acceptance pack and its nightly job: switch the schedule off.
- `CLAUDE.md` on main is stale. It tells every agent to read six October "closeout" documents first, so cheap workers burn their context on history. Replace it with one page.

**Brief corrections:** the policy is named `…VNEXT_1` in code but reports version `…VNEXT_2`. The old giant `globals.css` and `theme-glass.css` are gone; there are now 35 CSS files (20,044 lines) on one token file.

## 3. Roadmap, in rank order

Three lanes run side by side: **Routing** (R), **Ride and phone** (P), **Look** (L). One milestone in progress per lane. "CI" means GitHub's runners, which are free for this public repo and keep heavy runs off docker-dev.

| # | Lane | Milestone and what the rider sees | Why it beats Google / Gaia | Pass/fail check | Worker · machine · size |
|---|---|---|---|---|---|
| 1 | R | **Route scorecard.** A one-page report: 20 real rides, us against the fastest route and against what riders actually rode | Nobody else can show this | `npm run scorecard` exits 0, writes the report, and two runs give identical results | Codex Sol · docker-dev · M |
| 2 | P | **Ride simulator.** Real GPX rides replayed through the navigation code | Finds missed and late turns before a rider does | `npm run ride-sim` passes 5 scenarios on 10 tracks, in CI | DeepSeek · docker-dev · M |
| 3 | L | **One clean front door.** Open the app: search, Loop, Ride. Hiking, music, cameras and Ask move to Settings | Google-simple first screen with a rider's options one tap away | Browser test: cold load to a planned route in 3 taps or fewer; shots gallery for phone and desktop, both themes; then record screenshot baselines | Sonnet · docker-dev, CI · M |
| 4 | R | **Zero trust failures.** Never routed down a private drive, a gated forest road, a closed road, a dead-end spur or a track too rough for your bike | Google sends cars up private lanes; Gaia does not route for you | Scorecard trust column is 0 on the 20 rides and on a 20-ride hold-out set | Codex Sol · docker-dev, Windows PC if the graph is rebuilt · L |
| 5 | P | **Handlebar ride screen.** One next action, glove-size targets, readable in sun, nothing else | Google's ride view is for cars; Gaia is a map viewer, not a turn-by-turn ride screen | Simulator filmstrip plus automatic checks: map 80% or more, controls 56 px or more, contrast 7:1, one primary action; owner picks from a gallery | Sonnet · docker-dev, Mac for iPhone shots · M |
| 6 | P | **TestFlight (internal).** Install from TestFlight, no more 6-hourly re-signing | Getting it on the phone at all | Build number listed by App Store Connect; Maestro plan-and-start and free-ride flows pass on the simulator | Opus via `fleet run mac` · MacBook · M (needs the owner's Apple enrolment) |
| 7 | R | **Gravel that is really gravel.** Ask for dirt, get dirt; ask for twisty, get twisty | The core reason to choose this app | Scorecard: 16 or more wins of 20, hold-out within 2 rides of that; every shadow flag is switched on or deleted | Codex Sol · docker-dev plus Windows PC · L |
| 8 | P | **Dead-zone ride.** "Save for offline" on any ride; airplane mode still works | Google cannot keep a custom route offline; Gaia charges for offline maps (confirm by hand) | Browser test: plan, save, go offline, reload, simulated ride finishes with map tiles and prompts. Same on the iPhone simulator with the network off | Codex Sol · docker-dev, MacBook · L |
| 9 | P | **Laptop to phone.** A QR code on the desktop route; scan it, tap Start | No account needed | Browser test: desktop plan, open its link in a phone-size window, same route, Start is enabled | DeepSeek · docker-dev · S |
| 10 | L | **Rider map style, free.** Our own day and night map: gravel drawn as gravel, twisty roads stand out, quiet clutter. No Mapbox needed | Google shows no road surface. This is the "most beautiful, free" ask | Shots at 5 fixed places, 3 zooms, 2 themes; browser test sees zero Mapbox requests on the default setup; owner picks in a blind A/B. **Next up (owner, 2026-12-28): our own tiles and no Mapbox by default. Work order: `docs/own-map.md`** | Sonnet · docker-dev · M |
| 11 | R | **Will my bike make it?** One line per route: "Fine for your bike: 12 mi gravel, 0.8 mi rough track, 2 mi unknown", worst stretch one tap away | Neither rival knows your bike | Unit tests over 6 routes and 3 bikes; shots of the line | DeepSeek · docker-dev · M |
| 12 | R | **Gates and closures you can see, plus one-tap report.** "Checked today: 5 sources" on the route; a big "gate closed / road bad" button while riding that reroutes your next plan | Fresher than either rival where it matters | Live-router test with a known closure; browser test: report a road, plan again, the road is avoided | DeepSeek for the screen, Codex Sol for routing · docker-dev · M |
| 13 | R | **Mid-Atlantic coverage** (stretch): add NY, MD, DE, WV, VA, which covers the Mid-Atlantic BDR | More of where the owner's riders go | Router reports the new box; 10 new regional rides with zero trust failures; planning time still inside the bar | Codex Sol · Windows PC build · L (needs an owner call on production memory). **Router live 2026-12-24**, memory-mapped in about 1 GB; Virginia only down to about 38.2° N. Scorecard 15/20 against 16/20 on the old map, no trust failures: the State College to Rothrock loop was the one lost, and is won back since dead ends are cut off good loops (below): 16/20, NJ 5/10, regional 4/10, no trust failures |
| 14 | L | **National ride library: find a great ride anywhere in the country and follow it.** Explore shows rides across all 51 states (state counts, clusters, then lines), opens any one on its ride page, with credit and source link | Rivals cover the country; we only covered PA/NJ | Unit tests for the client store and filters; browser test on the fixture pack at 390 x 844; shots at 390 x 844 and 320 x 568, Day and Night | Sonnet · GitHub CI · L |
| 15 | L | **What's here, anywhere.** (Owner, 2026-12-27.) Hold any spot, even deep in a forest, and read whose land it is, weather, nearest gas, rivers, stories, animals, rock, sky and road record; satellite by season; layers for snow, lightning and rock. Ideas and open data come from God's Eye View; we take what helps on a motorcycle and leave the rest. Next: storm risk, more street photo sources, river gauges on the map, cell coverage | Google knows businesses, not back roads; REVER has none of it | Every source fails on its own row and never reads as "nothing here" (unit tests); four real remote spots answer in under 3 s each | Opus · docker-dev · M |

Rough timing: weeks 1–2 do 1, 2, 3 and start 6. Weeks 3–6 do 4, 5, 9. Weeks 6–10 do 7, 8, 10. Weeks 10–13 do 11, 12, then 13 if memory allows.

## 4. The autonomous loop (nothing new to build)

Uses what is on main from #203: `AGENTS.md`, and `paseo.json`, which sets up every new worktree by itself.

1. **The plan** lives in one file, `docs/PLAN.md` (this document). Opus turns the next milestone into at most 8 GitHub issues. Each issue has one rider-facing sentence, the named files, and a pass/fail command.
2. **Pick up.** An Opus session starts workers in Paseo worktrees off `origin/main`: DeepSeek V4.1 Flash (OpenCode or Pi) for bounded jobs, `delegate sol --wt <slug>` for routing and hard bugs, Sonnet for screens. At most 2 light workers plus 1 heavy at a time; overflow goes out with `fleet run auto`.
3. **Prove.** On docker-dev a worker runs only typecheck, lint and the unit tests for the files it touched, then opens a PR. **GitHub CI is the gate of record**: full unit tests, architecture tests, build, and (added in task 3) the browser tests. Routing PRs must attach a scorecard run. Screen PRs must attach a before/after shots gallery, and after milestone 3 must pass the screenshot baselines.
4. **Review.** Opus checks the evidence against the issue's pass/fail line and merges. Opus cannot waive a gate. Two failed attempts by a cheap worker means one attempt by Codex Sol; if that fails too, the issue is parked with a note. No retry loops.
5. **Ship.** Twice a week at most. Opus sends the owner one message: what changed in rider words, three screenshots, the scorecard line. The owner says go; `release.sh` deploys and rolls back by itself if the smoke test fails.

**The owner is pinged only for:** ship-day go or no-go; one taste pick a week at most, always as side-by-side pictures; money, accounts and hardware; a ride-day form roughly every three weeks.

**Rules that stop churn** (go into `AGENTS.md`):
- Work-in-progress limit: 3 open PRs. Nothing new starts while a PR is more than 3 days old.
- *(Freezes lifted 2026-12-25.)*
- No new documents. Handoffs go in the PR description. Only `docs/PLAN.md` and the scorecard result are updated.
- No new "shadow" switches. A routing change is turned on or deleted in the same PR, decided by the scorecard.
- Taste is decided once, written in the `DESIGN.md` decision log, and never re-asked. A change to an approved screenshot without a log line fails review.
- A flaky browser test gets one rerun, then moves to a non-blocking job with an issue. Never "rerun until green".
- At most 1 PR in 5 may be plumbing. Every other PR must start with a sentence a rider would understand.

## 5. Route scorecard spec

**The 20 rides** (one checked-in file, `tests/scorecard/rides.json`):
- 12 from the 112 real rider routes: 6 dirt loops and 6 twisty paved rides, spread across the state. The rider's own track is the ground truth.
- 4 dirt trips already used in `scripts/ride-formula-benchmark.ts` (Pine Grove Furnace, Rothrock, Lock Haven to Slate Run, Williamsport to Waterville).
- 4 everyday A-to-B rides from `tests/real-router/routing-quality-corpus.ts`.
- A second set of 20 from the same catalog is the **hold-out**. It is run only on ship days, so nobody can tune to it.

**Who is compared, legally and for $0:**
- **OpenGravel:** the same code path as the live planner (`planRide`).
- **Fastest baseline:** our own router's fastest profile. This is the honest stand-in for Google, and is labelled that way. No Google API calls and no scraping: Google's terms restrict storing and reusing their results, and it is not worth the risk for a public project.
- **Google, by hand:** the report prints an official Google Maps directions link for each ride. Once a quarter someone opens the 20 links and types in Google's time and miles (20 minutes). Those numbers sit beside ours.
- **The rider's own line (scorecard v2):** for the 12 rides that came from a real rider's track, the track is put onto our roads with the app's road matcher and measured with the same code. It is a ruler, not a contestant: it never plans anything and is never scored as "match the rider". It only proves the measure can tell a rider's favourite road from the fastest one.
- **Gaia, by hand, once:** a capability checklist with screenshots, because Gaia has no routing service to call: does it propose a gravel loop, show surface, speak turns, work offline for free, know my bike, know closures, and what does it cost.

**Measured per ride, same code for every contestant** (reuse the yardsticks in the benchmark script):
1. Good miles: dirt miles in gravel modes. In curvy mode, the planner's own bend miles (`heading-fun-v2` / `road-bends-v1`, `src/domain/geometry/road-bends.ts`): sustained (at least 30 m), same-direction arcs under 175 m radius, weighted more below 100 m, on roads that earn. A highway sweeper, a junction corner, a town street, a ramp or a roundabout earns nothing, and a motorway, trunk or primary only where its arc is under 100 m. Junction vertices and road-class changes are suppressed, so a change of road is never a bend. v1 counted raw tight corners, which a zig-zag through a street grid could farm.
2. Busy-road share.
3. Extra time against the fastest route (loops: distance from the requested time).
4. Rider match: how much of the real rider's track our route found (shown, not scored).
5. Trust failures: private or no-access road, gate without permission, closed on the ride date, beyond the bike's limit, sand, dead-end spur over 300 m, U-turn.
6. Unknown-surface share (shown; unknown is never counted as gravel) and planning seconds.
7. Router calls per plan and first-route seconds (how long until the first route came back), with the 75th percentile. The plan's cap is 6 calls.

**Scoring:**
- **Win:** zero trust failures, inside the time budget (A-to-B: at most 35% over fastest; loops: within 15% of the asked time), good miles at least 1.5 times the baseline and at least 3 miles more, busy share no more than 10 points worse. For loops, good-mile share of 35% (gravel) or, for curvy, 2.39%: 75% of the median share of the riders' own tuning lines (set once from what riders rode, not from what our router returns, and frozen with the `rides.json` hash in `scripts/scorecard/frozen-threshold.ts`; a test fails if the file changes without a deliberate `npm run scorecard -- --freeze-threshold`).
- **Loss:** any trust failure, over budget, or fewer good miles than the baseline. Anything else is a tie.
- **Headline:** "16/20 wins, 0 trust failures, +N good miles for +M minutes".
- **Yardstick check:** the rider's own line must beat the fastest route on good miles on at least 10 of the 12 tracked rides, or the run exits with code 2 and says the measure is not measuring fun.
- **v1 beside v2:** the report prints the old v1 headline next to the v2 one, so nobody can say the goalposts moved quietly.
- **Rule:** a routing PR may not lower wins or raise trust failures.

Cost: about 630 router requests (the planner alone makes up to 53 per plan today) and 9 minutes, run one at a time against the existing router through an SSH tunnel. Fixed request IDs keep loops repeatable.

**Why the old measure failed (2026-11-10/11).** The first v2 run said 10/20 wins and the yardstick check **failed**: the rider's own line beat fastest on good miles on only 8 of 12 tracked rides. The measure counted every metre inside a 1 km window that turned 25°/km, which is a 2,290 m radius; that is a highway sweeper, not a bend. On the four rides the yardstick missed, 77 to 93% of the metres it credited sat on arcs gentler than 175 m radius, and 60 to 86% on arcs gentler than 600 m. It also paid for the single vertex where a route changes road. And the riders' lines really are tighter than the fastest route on those roads: Hawley 8% of its length under 175 m radius against the fastest route's 5%, Green Lane 7% against 3%, Out and Back 8% against 3%, yet the loose measure preferred the fastest route on all three.

**The measure now (`road-bends-v1`).** A bend is a sustained, same-direction arc along one road: at least 30 m of arc under a 175 m radius, weighted up as it tightens (×2 under 30 m, ×1.6 under 60 m, ×1.3 under 100 m), on a road that earns. The 30 m minimum is what separates a bend from a change of road, because a junction is a single vertex with no arc; junction instruction vertices and road-class changes are suppressed as well, and town streets, service roads, links, roundabouts and city edges earn nothing. A motorway, trunk or primary earns only where its arc is under 100 m, so a highway sweeper scores zero however long it runs. This is Kurviger's radius idea on our own map data, measured from the geometry and ordered road runs the router already returns (`src/domain/geometry/road-bends.ts`, returned as `bendMeters` by `heading-fun-v2`), so the scorecard and, from step 2, the planner's ranking spend one number.

**Runs 4 and 6 (2026-11-11, tuning set, after the re-freeze).** v2 says 6/20 wins and 0 trust failures; v1 says 4/20. The two runs give identical verdicts on all 20 rides. The yardstick **passes**: the rider's own line beats fastest on good miles on 11 of the 12 tracked rides (needs 10). The twelfth is the Bald Eagle Dual Sport line, which the road matcher can place on only 72% of its track (39 separate 1.5 km stretches, 44 km, mostly forest tracks), so it is reported unmeasured and counted as a miss rather than padded with guessed dirt. Re-froze the Curvy loop bar from the riders' own lines: median rider share 3.19%, threshold 2.39% (75% of the median). Router calls per plan: 75th percentile 37 (cap 6). First-route seconds: 75th percentile 5.6 (a repeat run gave 6.1), slowest 34.0. Wins fell from 10 to 6 with the honest ruler: the Curvy-loop wins go from five to two (Green Lane and Out and Back), the Hawley loop now loses on tight bend miles to the plain fastest loop (1.0 against 1.3), and Allentown to Stroudsburg no longer clears the "3 more good miles" bar. That is the old ruler's sweepers disappearing, not a change in the routes: the honest read is that OpenGravel's loops and detours are not yet as twisty as the roads riders chose, which is what routing step 2 puts into the graph. The planner's ranking still uses heading-fun's heading credit, not `bendMeters`; step 2 makes them one number.

**Hold-out run (2026-11-11, run once, not tuned on).** v2 says 6/20 wins, the old v1 yardstick 2/20, and the yardstick passes 12 of 12 tracked rides, so the measure holds on rides it never saw. One route failed trust ("PGC Road is not open to motorcycles") and one plan hit a router blip (`provider-unavailable`) after the first answer, so its comparison is unavailable; both are reported as found. Router calls per plan: 75th percentile 40 (cap 6). First-route seconds: 75th percentile 11.6, slowest 35.6. Nothing from this set was used to set the measure or the threshold.

**Prize loops (2026-12-13, router v2, two tuning runs and NJ per side, docker-stable).** The routing plan's step 1a (wider atlas gates, two atlas calls) scored 9/20 against 9/20 on both tuning runs and 5/10 against 5/10 on NJ, short of its own "more than 2 extra wins" bar, so it was dropped. Instead, Curvy and Dirt OK loops now aim where the good roads are. A prize index built offline from the router's own graph (`infra/graphhopper/moto/prize-index/`) has about 100,000 cells of 0.01° × 0.013°. Each cell holds its mapped-dirt, bend, busy and through-road metres. From it the planner picks the three best different directions for the asked time without any router call, and each of the three engine seeds goes one way. More than 2 km from the start, a prize loop keeps to the graph's big through-road network (`og_through`), and Dirt OK leans on mapped dirt; unknown surface is never counted as dirt. GraphHopper still chooses every road, and the scorer is unchanged. The scorecard's call counter now passes the graph's encoded values through to the planner, as production does; measured that way, main is 10/20. Both runs agree: tuning 15/20 (2 thin), 0 trust failures, +187 good miles for +180 minutes, against main's 10/20 (3 thin) and +114 for +184. Router calls per plan: 75th percentile 32 and at most 54, against main's 47 and 93. First-answer seconds are unchanged. On NJ both sides score 5/10, with +43 good miles against +30 and a calls 75th percentile of 33 against 47. Three tuning rides cannot win on this map: the two dirt A-to-B trips, where no route with mapped dirt fits the time budget, and Crystal Cave, where busy-road evidence is unavailable. Still open:
- the planner's ranking sometimes keeps a loop the scorer rates lower;
- a loop dropped for one closed road could avoid just that road;
- the first quick answer and A-to-B detours do not use the index yet;
- Backroads has no scorecard ride;
- calls are still far above the cap of 6.

**Dead ends cut off good loops (2026-12-24, Mid-Atlantic router, two runs of tuning, NJ and regional per side, alternating on one machine).** A loop that fits the ride time but rides one dead-end road and back used to be thrown away for a fresh seed. Now the dead end is cut off its line and the router follows the rest. The result is kept only when it is the same ride (97% of it within 30 m), clean, in time and clear of closed bridges, and it is judged as the loop it is. Both runs: tuning 16/20 against 15/20 (+158 good miles for +156 minutes against +146 for +164), NJ 5/10 on both sides, regional 4/10 on both sides, no trust failures anywhere. First-answer times are about the same (tuning 75th percentile 0.9 s against 0.7, slowest 4.6 against 3.9; regional 1.6 to 2.3 against 2.3 to 2.5, slowest 2.5 to 4.9 against 5.5 to 6.4). Following a line takes several short calls, so router calls per plan rise (tuning 75th percentile 22 against 17, regional 54 against 42).

**Lean prize loops (2026-12-13, same router, two tuning runs and NJ).** Every lane's loops on all 18 scorecard loops were measured on the scorecard's own rules. On each of the 15 loops where some lane won, the surface lane (adventure) or the balanced lane (scenic) had a winner. The fastest and twisty lanes added no win of their own. No atlas tour was ever picked or won (each one retraced a dead end or ran long). So a prize loop now:
- asks just those two lanes (a ride that keeps off dirt has no surface lane, so the twisty lane takes its place);
- sends no atlas tours;
- does not try a way whose engine loop points would land off the connected roads (Green Buch's third way pointed into Maryland, off the graph, and cost every lane three refused calls);
- re-asks a dead-end loop with a fresh seed only when its loop fits the ride time.

Both tuning runs agree on every ride: 15/20 (2 thin), 0 trust failures, +187.6 good miles for +175.2 minutes. Router calls per plan: 75th percentile 14, 95th 18, most 19, against 32, 45 and 54 before. A full loop plan now takes a median of 2.6 s (slowest 10 s), against 7.1 s (31 s). NJ stays 5/10 with 0 trust failures and a calls 75th percentile of 11 against 33. NJ good miles are +37.5 against +43.4, all from rides whose verdict did not change; Branchville, a tie either way, lost its fastest-lane loop.

Tried and dropped: one correction per seed and no dead-end re-asks saved three more calls (75th percentile 11) but lost three wins. Bald Eagle Dual Sport became a loss on a dead end, and Phoenixville and Frenchtown fell to ties. The calls left are mostly corrections toward the ride time, plus dead-end re-asks that do find the picked loop (Phoenixville's). Reaching 6 needs loops built from the index's own anchors on a rider-aware core, not fewer asks.

**Hold-out run (2026-12-14, ship day, lean prize loops, run once, not tuned on).** v3 13/20 (1 thin); the v2 rule says 10/20 against 6/20 on 2026-11-11, and the old v1 yardstick 6/20 against 2/20. The yardstick passes 12 of 12. The one trust failure is the same as in November (Wayne County Rock Crusher, "PGC Road is not open to motorcycles"), and Groundhog Ride hit a `provider-unavailable` blip, as one ride did then. Router calls per plan: 75th percentile 14 and at most 23, against 40. First-answer seconds: 75th percentile 11.3 against 11.6. Review fixes shipped with it: a dual-sport rider who chose pavement gets no dirt pull, and a start the connected-road rule cannot leave falls back to the plain search.

**Loops near water and the map's edge (2026-12-27, Mid-Atlantic router, tuning, NJ, regional and hold-out per side).** Loops started near a big river, a coast or the edge of the map often missed the time asked, because they were aimed across water or off our roads. Now a loop is only aimed where the rider can get to without a toll bridge, steered loops that all miss the time also try the plain search, and a start with no roads of ours says so. The prize index is rebuilt from the whole Mid-Atlantic graph; the old one stopped at the first map's edge. With the new code and index against main and the old index: tuning 16/20 on both sides (3 thin against 2, +128 good miles against +139, the same one fastest-reference failure), NJ 5/10 on both (+38 against +39), regional 4/10 on both (+38 against +36), hold-out 13/20 on both (0 thin, +254 against +222). No trust failures anywhere. With the old index the new code scores the same as main. Router calls per plan, 75th percentile: tuning 33 against 32, NJ 27 against 17, regional 30 against 65, hold-out 45 against 40. The new check, `npm run scorecard:towns`, asks for loops from towns by the water: 1 of 44, 2 of 44 and 6 of 131 first rides were more than 20% off the time asked. Still open: Fast loops by the water are the ones that miss most, and calls are far above the cap of 6.

**Longer rides offered on trips (2027-01-02, Mid-Atlantic router, tuning twice and NJ per side, docker-stable).** A Curvy or Dirt trip whose good roads need more than 35% extra time came back as the plain fastest way: 14 of 20 measured A-to-B trips had almost no good miles, and no screen could ask for the 75% limit the planner already had. The ride card now offers the longer ride that was found, with its miles and its minutes. Up to two detours through known good roads (from the prize index, trips of 5 to 80 miles) join the one-wave search, reached on the quickest roads, so a plan asks the router at most 7 times in the wave instead of 5. On the 20 trips: 3.3 good miles before, 4.5 at the usual limit now, 43.1 when every offer is taken (38.6 without the detours), and an offer always gave the ride it named. Scorecard: tuning 15/20 on main and 14/20 and 15/20 on this branch. The ride that moved, Bald Eagle State Forest, is a loop, which this change does not touch, and it came back on the second run; the router was also serving other requests during the first. NJ 5/10 on both (+38.7 good miles against +37.9). No trust failures. The four A-to-B ties stay ties: the scorecard holds trips to 35%.

## 6. Top risks, and what not to build

1. **Breadth creep returns.** It is the proven failure here. The freeze list and the WIP limit are the fix. Owner confirmed on 2026-11-10: hiking is frozen for 90 days.
2. **The production box is full.** 8 GB, swap 96% used, app plus two routers. Milestone 13 cannot land there as is. Stopping the hiking router would free about 1 GB. *(Solved 2026-12-24: the graph is read from disk pages, about 0.9 GB instead of 2.6 GB. Disk is now the tight part.)*
3. **Apple.** No TestFlight without the paid programme. Public release of a web-wrapper app can be rejected as too thin, so stay on internal TestFlight for these 90 days. The Mac has about 14 GB free and is on a small charger.
4. **Maps bill and terms.** The best-looking maps today come from Mapbox's free tier through a non-Mapbox renderer. A public launch can exhaust the quota, and the terms should be read. Milestone 10 removes the dependency.
5. **Rider route licence.** Closed 2026-11-11: the owner confirmed full permission to show the 112 catalog routes (Explore and the map), with the source credit kept on each.
6. **Tuning to the test.** 20 rides is small. The hold-out set and the owner's ride days are the guard.
7. **Cheap workers in huge files** (`host.ts` 3,408 lines, `ride.css` 3,071, `ride-focus-store.ts` 2,733). Name the files in every issue, and give routing core to Codex Sol.
8. **Flaky gates.** If CI's browser job is unreliable, agents will learn to ignore red. Quarantine flakes in week 1.

*(Update 2026-12-25: the owner lifted this list with the freezes. AI work prefers on-device models; see #534.)* **Do not build:** the native SwiftUI rewrite, CarPlay, Android, anything for hiking, group rides, fuel briefing, a social feed, accounts or cloud sync, more AI, 3D flyover, street-level photos, more weather layers, a second router engine, nationwide coverage, region-wide offline packs, another test framework, another design-token migration.

## 7. First three tasks for tomorrow

**Owner, 10 minutes:** (a) join the Apple Developer Program, $99 a year, because approval takes days; (b) say yes or no to freezing hiking for 90 days.

### Task 1: Route scorecard v1 (run with `delegate sol --wt og-scorecard`)

```
This codebase is yours. Repo: OneBigHen/OpenGravel, branch from origin/main. Read AGENTS.md first.
Goal: `npm run scorecard` produces a one-page report comparing OpenGravel with the fastest-route
baseline on 20 real rides. Measurement only: do not change routing behaviour.
Build on what exists: scripts/ride-formula-benchmark.ts (planRide entry point and yardsticks: dirt
share, Franco curvature, busy share, minutes), tests/real-router/routing-quality-corpus.ts, and
data/catalog/routes.json.gz (112 real rider tracks; reuse the catalog's own polyline decoder).
Deliver:
1. tests/scorecard/rides.json: 20 tuning rides + 20 hold-out rides (12 catalog rides, 4 dirt trips
   from the benchmark script, 4 corpus A-to-B rides per set), each with start, end or loop minutes,
   mode (gravel | dual-sport | curvy), a fixed request ID, and the rider track where one exists.
2. scripts/scorecard/: per ride and contestant (OpenGravel, fastest profile) compute good miles,
   busy share, extra time, rider match, unknown-surface share, planning seconds, and trust failures
   (private/no access, track grade or smoothness beyond the bike, sand, road-authority closure,
   dead-end spur over 300 m, U-turn). Apply the Win/Tie/Loss rule in docs/PLAN.md section 5.
3. Output scorecard-out/latest.json and a self-contained index.html: headline line, one row per
   ride, an SVG sketch of each route, and a Google Maps directions link per ride (link only; never
   call Google). Add scorecard-out/ to .gitignore.
4. Unit tests with small fixtures for the dead-end, U-turn and Win/Tie/Loss functions.
Router: use GRAPHHOPPER_URL through `ssh -N -L 8989:127.0.0.1:8989 docker-stable`, strictly one
request at a time. Copy gravel-atlas-v3.sqlite from docker-stable:/var/lib/opengravel/ into your
worktree's ignored data folder (read-only copy; never write to production). Use production's
switches: OGV_DIRT_LOOP_GENERATORS=on, OGV_ATLAS_GENERATORS=off, OGV_RIDE_FORMULA=shadow,
OGV_FUN_GENERATORS=shadow, OGV_ROAD_AUTHORITY=on.
Pass/fail: `npm run scorecard -- --set tuning` exits 0; two runs give the same wins, ties, losses
and trust counts; npm run typecheck, lint and the new unit tests pass; no existing file under src/
changes behaviour. Do not run `npm run build` or the full test suite on docker-dev; open a PR and
let CI run them. PR description: today's headline ("Wins X/20, trust failures Y") and the three
worst rides in plain English.
```

### Task 2: Ride simulator gate (DeepSeek V4.1 Flash, OpenCode or Pi in a Paseo worktree)

```
Repo: OneBigHen/OpenGravel, new worktree from origin/main. Read AGENTS.md first.
Goal: `npm run ride-sim` replays rides through the real navigation code and fails on bad guidance.
Use the framework-free code in src/application/ride-session/ (navigation-engine.ts,
position-pipeline.ts, navigation-route.ts, reroute.ts). Model your position source on
src/infrastructure/ride/fixture-position-source.ts. Do not change any file under src/.
Deliver:
1. tests/ride-sim/: a replay position source that feeds timestamped fixes from a track at real
   speeds, with optional seeded GPS noise.
2. 10 tracks under tests/fixtures/ride-sim/, built from routes with turn instructions in
   tests/fixtures/route-plan (add small ones if needed; no network at test time).
3. Five scenarios per track: clean follow; 8 m GPS noise; a missed turn; 30 s with no GPS;
   a 2-minute stop.
4. Assertions: each turn is announced exactly once, at least 150 m or 8 s before it; nothing is
   announced after the turn is passed; no off-route alert in the clean, noisy and no-GPS runs; the
   missed turn raises off-route within 10 s and asks for a reroute; progress never goes backwards;
   arrival fires once.
5. A `ride-sim` vitest project, an `npm run ride-sim` script that prints a pass/fail table, and a
   CI step that runs it.
If a scenario exposes a real navigation bug, do not fix it and do not loosen the assertion: mark
that one case `it.fails` with a one-line reason and list every such case in the PR description.
Pass/fail: `npm run ride-sim` exits 0 in under 2 minutes; npm run typecheck and lint pass; open a
PR and let CI run the full suite. Never run `npm run build` on docker-dev.
```

### Task 3: Clear the runway (DeepSeek V4.1 Flash, small; Opus reviews)

```
Repo: OneBigHen/OpenGravel, new worktree from origin/main. Documentation and CI only: no file
under src/ may change.
1. Copy the master plan to docs/PLAN.md.
2. Replace CLAUDE.md with at most 60 lines: what OpenGravel is (one sentence from docs/PLAN.md
   section 1), the ten "Core invariants" kept word for word, "the plan is docs/PLAN.md", "everything
   else under docs/ is history, not a work order", and the production rules (never deploy without
   the owner; deploy only with infra/deploy/release.sh on docker-stable). Remove the "Read before
   changing code" list, "Current closeout priorities" and "Work log" sections.
3. In AGENTS.md add two sections taken from docs/PLAN.md: "Frozen areas" (section 2) and "Rules
   that stop churn" (section 4). Change "Before calling work done" to: on docker-dev run typecheck,
   lint and the unit tests for the files you touched; GitHub CI runs the full suite and the build.
4. In .github/workflows/acceptance.yml remove the nightly `schedule` trigger and keep manual runs.
   It has failed 40 nights in a row.
5. In .github/workflows/ci.yml add a pull-request job `e2e-critical`: npm ci, install Chromium,
   npm run build, `npx playwright test --project=critical-chromium --retries=1`, upload the report.
Pass/fail: CI is green on your PR including the new job; `wc -l CLAUDE.md` is 60 or less;
`grep -c "schedule" .github/workflows/acceptance.yml` prints 0; `git diff --stat origin/main -- src`
is empty. If browser tests fail in CI, list each failing test in the PR description and move only
those to a separate non-blocking job. Do not delete or skip them silently.
```

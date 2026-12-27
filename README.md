<p align="center">
  <img src="docs/media/hero.jpg" alt="OpenGravel: three gravel loops from Jim Thorpe, PA on a laptop, and turn-by-turn ride mode on a phone" width="100%">
</p>

<h1 align="center">OpenGravel</h1>

<p align="center">
  <strong>The open-source motorcycle route planner that goes looking for the good roads.</strong><br>
  Curvy tarmac, quiet backroads and gravel, compared honestly, then ridden turn by turn.
</p>

<p align="center">
  <a href="https://opengravel.henning.rodeo"><img src="https://img.shields.io/badge/try%20it-live%20demo-22a45d?style=for-the-badge" alt="Try the live demo"></a>
  <a href="#run-it-yourself"><img src="https://img.shields.io/badge/self--host-5%20minutes-243A35?style=for-the-badge" alt="Self-host in five minutes"></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="AGPL-3.0"></a>
  <a href="https://github.com/OneBigHen/OpenGravel/actions/workflows/ci.yml"><img src="https://github.com/OneBigHen/OpenGravel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=next.js" alt="Next.js 16">
  <img src="https://img.shields.io/badge/MapLibre-GL-396CB2?logo=maplibre" alt="MapLibre GL">
  <img src="https://img.shields.io/badge/routing-GraphHopper-4ab34a" alt="GraphHopper">
  <img src="https://img.shields.io/badge/tests-8%2C000%2B-6fe3a3" alt="More than 8,000 tests">
  <img src="https://img.shields.io/badge/PWA-installable-5aa9e6" alt="Installable PWA">
</p>

---

Every map app can get you there fast. Riders want something else: the road that climbs the ridge, the gravel shortcut, the loop that ends back home in time for dinner. OpenGravel plans for that ride. Open it and it has up to three loops from where you are, with the time, the miles and how much is gravel. Pick one, press Start, and it takes you there with big turn cards you can read in the sun.

It is free, it runs in your browser, it needs no account, and you can host the whole thing yourself.

<p align="center">
  <img src="docs/media/phones.jpg" alt="Three phones: loops from where you are, turn-by-turn ride mode, and a ride from the library" width="100%">
  <br><sub>Real routing around Jim Thorpe, PA. The ride screen is a simulated ride.</sub>
</p>

## What it does

### 🗺️ Find a ride
- **Loops from your door.** Say how long you want and how much gravel, and get up to three round trips that fit the time.
- **Or somewhere to go.** "Where to?" finds towns, gas, food, overlooks, camping and moto shops, and any of them can be a stop on the ride you already have.
- **Say it in your own words.** *"2 hours, some gravel, coffee halfway, back by 5."* It runs on your phone, shows what it understood, and changes nothing you did not ask for.
- **Shape it.** Keep a road you like, avoid one you don't, ride it the other way, or draw a line with your finger and it snaps to the roads.
- **Honest numbers.** Every ride shows its time, miles, and paved, unpaved and unknown surface. What the app doesn't know, it calls unknown.

### 🧭 A library of real rides
- **5,802 rides across all 50 states and DC** on the hosted site, from 222 sources. Each one credits its source and links back to it. Search by name, state, length or kind of road, or see what is good near you today.
- **A copy you host starts with 112 rides** in and around Pennsylvania, shared by riders in the [PA Adventure Bike Rides](https://www.facebook.com/groups/214850105910753/) community and the [Roost](https://roostlocker.com/) GPX locker.

<p align="center">
  <img src="docs/media/library.jpg" alt="The Library: rides near you today, the best within 75 miles, and a map of every ride" width="860">
</p>

### ⛅ Know before you go
- **Weather for when you leave**, from the National Weather Service, with ice and cold called out.
- **Daylight**: a warning when the ride ends after dark.
- **Closed roads** on the ride, and a way around when there is one.
- **Gas** along the way against your bike's range, climbs, and photos of the road where they exist.

### 🏍️ Ride it
- **Turn by turn**, with voice, speed limits, a high-contrast **Day** theme and a **Night** theme.
- **Far from the start?** It guides you there first, the quick way or the good way, and home again after.
- **Ask it out loud** in the iPhone app: gas, food, how far, skip this stop, head home.
- **Free Ride**: no route, just ride, with a nudge toward good roads nearby.
- **Record** any ride and keep it in your Library.

### 🔒 Yours, not ours
- **No account.** Rides, bikes and recordings live in your browser, and the app's own telemetry is off until you opt in.
- **GPX in, GPX out.** Import from Garmin, Calimoto, Kurviger, REVER or any other app, and export to your GPS.
- **Share a link**, with a preview of what it shows before anything leaves your device.
- **Installs** on iPhone, Android and desktop as a web app. There's also an iOS app in [`apps/ios`](apps/ios), not in the App Store yet.
- **Rides without signal**, and full offline maps and routing when you build a region pack ([`infra/maps`](infra/maps)).

### 📍 Where it works
Its own loops cover the **Mid-Atlantic, from New York to northern Virginia**. Everywhere else in the US the Library still works, with turn-by-turn on its rides, and any other trip gets a plain motorcycle route that says so. Outside our own map those routes and turns come from the public [FOSSGIS Valhalla](https://valhalla.openstreetmap.de/) server, or Stadia Maps if you set a key. Your own files and recordings are never sent there.

## Why another route app?

Calimoto, Kurviger and REVER are good apps. They are also closed, account-bound and increasingly paywalled, and your ride history lives on their servers. OpenGravel is the open alternative:

- **Free.** No "Premium" tier, no ride limits.
- **No account.** Your rides stay on your device unless you share them.
- **Open source** under AGPL-3.0. Read it, fork it, fix it.
- **Self-hostable**, and every provider (routing, tiles, search, weather) is swappable.
- **Honest.** Estimates are labelled as estimates, and unknown is shown as unknown, never as a guess.

## Run it yourself

You need **Node.js 24+**.

```sh
git clone https://github.com/OneBigHen/OpenGravel.git
cd OpenGravel
npm ci
npm run dev:demo      # no keys, no routing server: open http://localhost:3000
```

`dev:demo` loads the bundled rides in the **Library**. Planning, weather and search use labelled sample answers, so you can try every screen offline. Don't navigate with the demo routes.

**Real routing** needs a [GraphHopper](https://github.com/graphhopper/graphhopper) server with the four motorcycle profiles in [`infra/graphhopper/custom-models`](infra/graphhopper/custom-models) (`motorcycle_fastest`, `_twisty`, `_scenic`, `_adventure`):

```sh
cp .env.example .env.local   # set GRAPHHOPPER_URL (default http://127.0.0.1:8989)
npm run dev
```

Everything else is optional and set in `.env.local`: a Mapbox public token for terrain and satellite (OpenFreeMap is the free default), a self-hosted Photon geocoder, a places feed, and an OpenAI-compatible endpoint for "Describe a ride". See [`.env.example`](.env.example).

### Hosting it for other people

Every public API route has a per-IP limit (over it: `429` with `Retry-After`), and route planning and road matching also cap how many run at once so one crowd can't starve the router. Free-tier upstreams are protected too: the advisor and TomTom traffic tiles have shared daily budgets (`ADVISOR_DAILY_CAP`, `TOMTOM_TILE_DAILY_CAP`), and place searches are cached. If Mapbox refuses a request (quota spent, token revoked) the map switches to OpenFreeMap on its own.

Before going public: restrict your Mapbox token to your domain in the Mapbox dashboard, leave billing off on any free-tier AI key, and put a rate-limit rule at your CDN or reverse proxy. The limits above are per process, so run a single instance or enforce them at the edge.

Optional browser/PWA Spotify controls use PKCE and never stream audio in the browser. See the [Spotify setup guide](docs/spotify.md) for the private session key, callback allowlist and rider-owned app setup.

## How it works

```mermaid
flowchart LR
  UI["Plan · Ride · Library<br/>(React 19, MapLibre)"] -- typed commands --> APP["Application<br/>PlanningSession · RideSession"]
  APP --> DOM["Domain<br/>RideDocument · scoring · evidence"]
  APP -- same-origin API --> SRV["Server routes<br/>(Next.js 16)"]
  SRV --> GH["GraphHopper<br/>4 motorcycle profiles"]
  SRV --> EV["Road evidence<br/>surface · curvature · traffic"]
  SRV --> WX["NWS weather · Photon search"]
  APP --> IDB[("Your browser<br/>IndexedDB")]
```

- The **domain** is framework-free: ride documents, route scoring, curvature from real bend geometry, surface evidence.
- The **map never decides anything.** Map clicks become typed intents, and the application layer applies them as undoable commands.
- **Credentials stay on the server.** The browser only talks to its own origin.
- **Architecture tests** enforce those boundaries in CI, next to more than 8,000 unit and integration tests and a Playwright browser suite.

Read [`docs/architecture.md`](docs/architecture.md) before changing boundaries.

```sh
npm run lint && npm run typecheck && npm test && npm run build   # or: npm run verify
npm run test:e2e:critical                                        # Playwright, after a build
```

## Roadmap

- [ ] Our own loops beyond the Mid-Atlantic
- [ ] The iPhone app in TestFlight
- [ ] Talk to it while riding, tested in a real helmet
- [ ] More ride libraries. Got a club GPX collection? [Open an issue](https://github.com/OneBigHen/OpenGravel/issues).

## Contributing

Riders and developers are both welcome. Bug reports from real rides are gold. Start with [CONTRIBUTING.md](CONTRIBUTING.md); security reports go to [SECURITY.md](SECURITY.md).

## Credits

- **Bundled routes and photos**: members of [PA Adventure Bike Rides](https://www.facebook.com/groups/214850105910753/) and [Roost](https://roostlocker.com/). Every route credits the rider who posted it and links back to the original post; see [docs/ride-credits.md](docs/ride-credits.md). If you shared a route and want it credited differently or removed, [open an issue](https://github.com/OneBigHen/OpenGravel/issues). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- **Map data** © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Tiles from [OpenFreeMap](https://openfreemap.org/) / [OpenMapTiles](https://www.openmaptiles.org/).
- **Routing** by [GraphHopper](https://github.com/graphhopper/graphhopper), **search** by [Photon](https://github.com/komoot/photon), **weather** by the [National Weather Service](https://www.weather.gov/documentation/services-web-api), **rendering** by [MapLibre GL JS](https://maplibre.org/), **native navigation** by [Ferrostar](https://github.com/stadiamaps/ferrostar).

## License

Code: **GNU AGPL-3.0-only**; see [LICENSE](LICENSE). If you run a modified version as a public service, share your changes. The route library and photos belong to the riders who shared them and are **not** covered by the AGPL (see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). The OpenGravel name and logo aren't licensed for forks, so please pick your own name.

<p align="center"><sub>Built in Pennsylvania by riders, for riders. Check the road before you trust it. 🏍️</sub></p>

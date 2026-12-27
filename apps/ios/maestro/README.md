# iOS Maestro flows

The flows live at the repo root in [`.maestro/`](../../../.maestro/): look up a place, start a
planned ride, free ride, record, the app killed mid-ride, and the signal lost mid-ride.

They need macOS, one booted iOS simulator, Maestro and a built app. No CI job runs them. Build the
app with `CAPACITOR_SERVER_URL=http://localhost:3259` during `npm run sync`, start an OpenGravel
server anywhere the Mac can reach (M01 needs one with place search), and give its address to the runner:

```sh
node apps/ios/maestro/run.mjs http://localhost:3000          # all of them
node apps/ios/maestro/run.mjs http://localhost:3000 M14 M16  # just these
```

`run.mjs` moves the simulated bike and cuts the signal when a flow asks for it, so `maestro test`
by itself will not do.

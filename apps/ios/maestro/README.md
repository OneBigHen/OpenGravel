# iOS Maestro flows

The iOS flows live at the repo root in [`.maestro/`](../../../.maestro/): plan and start, free ride,
record, resume and offline ride.

They need macOS, a booted iOS simulator and a built OpenGravel app, and no CI job runs them. Set
`CAPACITOR_SERVER_URL` during `npm run sync` so the app loads an OpenGravel deployment it can reach.

```sh
maestro test .maestro/ --format junit --output maestro-report.xml
```

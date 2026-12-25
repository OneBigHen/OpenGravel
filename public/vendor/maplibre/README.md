# Vendored MapLibre worker

`maplibre-gl-worker.mjs` is MapLibre GL's own worker and the shared chunk it
imports, put into one file by `scripts/vendor-maplibre-worker.mjs`.

- **Served from here** because MapLibre builds its worker URL from a dynamic
  expression, which no bundler resolves. `src/infrastructure/map/maplibre/host.ts`
  registers this file with `setWorkerUrl` before it creates the map. Without it the
  failure is silent: the map paints its background and no source ever loads.
- **One file** because Safari does not ask the service worker for what a module
  worker imports. As two files, a kept ride opened with no signal had a blank map.

After changing the `maplibre-gl` version:

```sh
npm run vendor:maplibre
```

`tests/unit/infrastructure/maplibre/vendored-worker.test.ts` fails if the file was
made from another version or imports anything.

License: MapLibre GL JS is BSD-3-Clause; the license header is kept in the file and
the package's own `LICENSE.txt` ships with the dependency.

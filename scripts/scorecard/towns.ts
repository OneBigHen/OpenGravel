/** Do loops come back at the length asked, all over the map? The scorecard's rides never start in a
 * town hemmed in by water or near the map's edge, which is where a 2 hour ask once gave 5 hours.
 *   GRAPHHOPPER_URL=http://127.0.0.1:18989 npm run scorecard:towns -- [all|kingston,reading] [60,120,240] [balanced|curvy|dirt|efficient]
 * Tolls are avoided, as in the app. Prints each first and full answer, * marks the ride shown first.
 */
import { createGraphHopperProvider } from '../../src/infrastructure/routing/graphhopper/provider';
import { planRide } from '../../src/server/planning/plan-service';
import { createGravelAtlas } from '../../src/server/roads/gravel-atlas';
import { createPrizeIndex } from '../../src/server/roads/prize-index';

const TOWNS: Readonly<Record<string, readonly [number, number]>> = {
  // Water on one side: the Hudson, the Chesapeake, the coast.
  kingston: [41.93, -74], newburgh: [41.5, -74.02], poughkeepsie: [41.7, -73.92], beacon: [41.505, -73.97],
  peekskill: [41.29, -73.92], nyack: [41.09, -73.92], catskill: [42.217, -73.865], perthamboy: [40.51, -74.27],
  annapolis: [38.98, -76.49], stmichaels: [38.785, -76.22], havredegrace: [39.55, -76.09], capemay: [38.94, -74.9], lewes: [38.77, -75.14],
  // Inland, state by state.
  reading: [40.335, -75.927], hatboro: [40.17, -75.1], scranton: [41.41, -75.66], pittsburgh: [40.44, -79.99],
  newhope: [40.364, -74.951], oneonta: [42.45, -75.06], albany: [42.65, -73.75], culpeper: [38.47, -78], harrisonburg: [38.45, -78.87],
  // Off the map: the answer must be "outside-coverage", not an error.
  longisland: [40.85, -73.1], danbury: [41.39, -73.45],
};
const SWITCHES = { OGV_RIDER_MODES: 'on', OGV_DIRT_LOOP_GENERATORS: 'on', OGV_ATLAS_CALLS: '4', OGV_TRAFFIC_LIVE_AVOID: 'off' };

async function main(): Promise<void> {
  const [towns = 'all', lengths = '120', style = 'balanced'] = process.argv.slice(2);
  let calls = 0;
  const provider = createGraphHopperProvider({
    baseUrl: process.env.GRAPHHOPPER_URL ?? 'http://127.0.0.1:8989', riderModesEnabled: true,
    fetcher: (input, init) => { calls += 1; return fetch(input, init); },
  });
  const gravelAtlas = createGravelAtlas(process.env.OGV_GRAVEL_ATLAS_PATH ?? 'data/scorecard/gravel-atlas-v3.sqlite');
  const prizeIndex = createPrizeIndex(process.env.OGV_PRIZE_INDEX_PATH ?? 'data/scorecard/prize-index-v1.tsv');
  let asked = 0; let off = 0; let seconds = 0;
  for (const town of towns === 'all' ? Object.keys(TOWNS) : towns.split(',')) {
    const place = TOWNS[town];
    if (place === undefined) throw new Error(`Unknown town: ${town}`);
    const start = { lat: place[0], lon: place[1] };
    for (const minutes of lengths.split(',').map(Number)) {
      let row = `${town} ${minutes}`.padEnd(18);
      for (const includeAlternatives of [false, true]) {
        calls = 0;
        const from = performance.now();
        const result = await planRide({
          identity: { rideId: 'towns', rideRevision: 1, planningGeneration: 1 },
          request: {
            requestId: `towns_${town}_${minutes}`, origin: start, destination: start, stops: [], shaping: [], avoidPolygons: [], roadSpans: [],
            profile: 'motorcycle_fastest', discovery: { targetMinutes: minutes, toleranceMinutes: minutes * 0.15 },
            options: {
              includeAlternatives, avoidHighways: false, tollPolicy: 'avoid', vehicle: 'motorcycle', traffic: 'protect-ride', departureNow: true,
              roadCharacter: style === 'dirt' ? 'balanced' : style as 'balanced' | 'curvy' | 'efficient',
              surfacePreference: style === 'dirt' ? 'dirt-preferred' : 'mixed',
              bike: { category: 'touring', maintainedGravel: 'allow', roughTracks: 'avoid' },
            },
          },
        }, { provider, env: SWITCHES, gravelAtlas, prizeIndex, roadAuthority: null, basicRouter: null });
        const took = (performance.now() - from) / 1000;
        seconds += took;
        row += `| ${includeAlternatives ? 'full' : 'first'} ${took.toFixed(1)}s ${calls} calls `;
        if (!result.ok) { row += `${result.error.code} `; continue; }
        const lead = result.bundle.selectedRouteId;
        asked += 1;
        for (const ride of result.bundle.candidates) {
          const length = ride.durationSeconds / 60;
          if (ride.id === lead && Math.abs(length - minutes) > minutes * 0.2) off += 1;
          row += `${ride.id === lead ? '*' : ''}${Math.round(length)}m `;
        }
      }
      console.log(row);
    }
  }
  console.log(`${off} of ${asked} first-shown rides are more than 20% off the time asked; ${seconds.toFixed(0)} s in all.`);
}
main().then(() => process.exit(0), (error: unknown) => { console.error(error); process.exit(1); });

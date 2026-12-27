/**
 * "Add a stop" on a ride's own page (#533): the home opens on that ride with
 * its stop search up. Kept in memory only, so a reload is the plain home. The
 * home may mount more than once on its way in, so the ask stands until the
 * search it opened is closed, or half a minute has gone by.
 */
const STANDS_MS = 30_000;
let askedAt: number | null = null;

export function askForStop(): void { askedAt = Date.now(); }

export function stopAskedFor(): boolean { return askedAt !== null && Date.now() - askedAt < STANDS_MS; }

export function stopAskDone(): void { askedAt = null; }

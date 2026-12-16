/**
 * The app's own location fixes, as a page-wide signal.
 *
 * In the iOS app the native shell owns location (the web view's per-page
 * prompt never says "granted"). Each fix it reads is announced on `window`
 * under this event name, with `{ lat, lon }` as the detail, so screens that
 * only need "where is the rider roughly" (the Auto day/night theme) can follow
 * it without reaching into the native layer.
 */
export const NATIVE_FIX_EVENT = "og:native-fix";

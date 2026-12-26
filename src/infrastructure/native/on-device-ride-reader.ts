import type { OnDeviceRideReader } from "@/application/planner/on-device-ride-reader";

/**
 * The native shell's on-device model, when the app has one to offer: Apple
 * Foundation Models on iOS 26 and later, ML Kit's Gemini Nano on Android. The
 * plugin answers `{ available: false }` on a phone without a model, and the web
 * app has no plugin at all; both read the ride with the rules alone.
 */
interface RideReaderPlugin {
  isAvailable(): Promise<{ readonly available?: boolean }>;
  readRide(input: { readonly text: string; readonly now: string; readonly sunset: string | null }): Promise<unknown>;
}

interface CapacitorScope {
  readonly Capacitor?: {
    readonly isNativePlatform?: () => boolean;
    readonly Plugins?: { readonly OpenGravelRideReader?: Partial<RideReaderPlugin> };
  };
}

export function nativeRideReader(scope: CapacitorScope = globalThis as CapacitorScope): OnDeviceRideReader | null {
  const capacitor = scope.Capacitor;
  const plugin = capacitor?.Plugins?.OpenGravelRideReader;
  if (capacitor?.isNativePlatform?.() !== true || typeof plugin?.readRide !== "function" || typeof plugin.isAvailable !== "function") return null;
  const { readRide, isAvailable } = plugin as RideReaderPlugin;
  let available: Promise<boolean> | null = null;
  return {
    async read(text, context, signal) {
      available ??= isAvailable.call(plugin).then((answer) => answer.available === true, () => false);
      if (!(await available) || signal.aborted) return null;
      return readRide.call(plugin, { text, now: context.now, sunset: context.sunset });
    },
  };
}

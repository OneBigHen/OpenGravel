/**
 * The rider's voice through the app's own OpenGravelListen plugin
 * (apps/ios/ios/App/App/OpenGravelListenPlugin.swift): recognised on the phone,
 * never sent anywhere. `undefined` in a browser and in an app build that
 * predates the plugin, so the ride simply shows no microphone.
 */

import type { RideListenPort } from "@/application/ride-session/ride-voice";
import { nativeShellSpeech } from "@/infrastructure/ride/native-shell";

interface ListenPlugin {
  isAvailable(): Promise<{ readonly available?: boolean }>;
  listen(options: { readonly maxSeconds: number; readonly phrases: readonly string[] }): Promise<{ readonly text?: string }>;
  stop(): Promise<unknown>;
}

interface CapacitorScope {
  readonly Capacitor?: { isNativePlatform?(): boolean; readonly Plugins?: { readonly OpenGravelListen?: ListenPlugin } };
}

/** Longer than anything the ride understands takes to say. */
const LISTEN_SECONDS = 6;

export function nativeListen(scope: unknown = globalThis): RideListenPort | undefined {
  const capacitor = (scope as CapacitorScope | undefined)?.Capacitor;
  if (capacitor?.isNativePlatform?.() !== true) return undefined;
  const plugin = capacitor.Plugins?.OpenGravelListen;
  if (typeof plugin?.isAvailable !== "function" || typeof plugin.listen !== "function" || typeof plugin.stop !== "function") return undefined;
  const speech = nativeShellSpeech(scope);
  return {
    available: async () => {
      try { return (await plugin.isAvailable()).available === true; } catch { return false; }
    },
    listen: async (phrases) => {
      try {
        const { text } = await plugin.listen({ maxSeconds: LISTEN_SECONDS, phrases });
        return { status: "heard", text: text ?? "" };
      } catch (error) {
        return { status: (error as { readonly code?: unknown } | null)?.code === "denied" ? "denied" : "failed" };
      }
    },
    stop: () => { void plugin.stop().catch(() => undefined); },
    say: async (text) => {
      try { await speech?.speakText?.(text); } catch { /* A silent answer is still on the card. */ }
    },
  };
}

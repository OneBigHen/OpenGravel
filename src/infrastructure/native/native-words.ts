/**
 * Apple's on-device language model, through the app's own OpenGravelWords plugin
 * (apps/ios/ios/App/App/OpenGravelWordsPlugin.swift). `undefined` in a browser and
 * in an app build that predates the plugin; a phone without the model reads nothing.
 */

import { plainWords, type RideWordsPort } from "@/application/planner/plain-words";

interface CapacitorScope {
  readonly Capacitor?: { isNativePlatform?(): boolean; readonly Plugins?: { readonly OpenGravelWords?: { read?(options: { readonly text: string }): Promise<unknown> } } };
}

/** A rider will not wait longer than this for words to be worked out. */
const READ_MS = 8_000;

export function nativeWords(scope: unknown = globalThis): RideWordsPort | undefined {
  const capacitor = (scope as CapacitorScope | undefined)?.Capacitor;
  const plugin = capacitor?.isNativePlatform?.() === true ? capacitor.Plugins?.OpenGravelWords : undefined;
  if (typeof plugin?.read !== "function") return undefined;
  const read = plugin.read.bind(plugin);
  return {
    read: async (words) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), READ_MS); });
        return plainWords(await Promise.race([read({ text: words }), late]), words);
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

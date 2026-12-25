// Runs before the app becomes interactive (Next.js instrumentation-client): the place for polyfills.
import { installAbortSignalAny } from "@/infrastructure/browser/abort-signal-any";

try {
  installAbortSignalAny();
} catch {
  // A browser that refuses the polyfill keeps its own behaviour.
}

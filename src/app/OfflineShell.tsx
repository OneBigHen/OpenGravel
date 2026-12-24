"use client";

import { useEffect } from "react";

/**
 * The offline copy is 3 MB, more than the page itself, and it is fetched again
 * after every release. Started with the page it took the connection from the
 * map and the first rides, so it waits for them.
 */
export const OFFLINE_COPY_AFTER_MS = 5_000;

/** Cache the production shell in browsers and supported native web views. */
export function OfflineShell({ assetBasePath = "" }: { readonly assetBasePath?: string }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const buildId = process.env.NEXT_PUBLIC_OGV_SHELL_BUILD_ID;
    if (!buildId) return;
    const timer = setTimeout(() => {
      void navigator.serviceWorker.register(`${assetBasePath}/sw.js?build=${encodeURIComponent(buildId)}`, {
        scope: `${assetBasePath}/`,
        updateViaCache: "none",
      }).catch(() => {
        // Unavailable storage, an interrupted install or an unsupported browser
        // leaves the page usable online; Settings continues to warn about restart.
      });
    }, OFFLINE_COPY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [assetBasePath]);
  return null;
}

"use client";

import { useCallback, useEffect, useState, type ComponentType } from "react";

/**
 * For `dynamic(...)`: a part of the screen that is only fetched when it is
 * needed. Without signal that fetch fails, and React hands the failure to the
 * whole page: a planned ride became "This page couldn't load". Here only the
 * part itself is missing. It says so, and it comes back by itself with the
 * signal or on a tap.
 */
export function onDemand<P extends object>(
  load: () => Promise<ComponentType<P>>,
  /** What the rider is told is missing; null leaves the gap silent. */
  missing: string | null,
): () => Promise<ComponentType<P>> {
  function Missing(props: P) {
    const [found, setFound] = useState<{ readonly Part: ComponentType<P> } | null>(null);
    const again = useCallback(() => {
      load().then((Part) => setFound({ Part }), () => undefined);
    }, []);
    // React keeps this stand-in for good, so opening the part again asks again.
    useEffect(() => {
      again();
      window.addEventListener("online", again);
      return () => window.removeEventListener("online", again);
    }, [again]);
    if (found !== null) return <found.Part {...props} />;
    if (missing === null) return null;
    return (
      <p className="og-composer__reason" role="status">
        {missing} <button type="button" className="og-secondary" onClick={again}>Try again</button>
      </p>
    );
  }
  return () => load().catch(() => Missing);
}

"use client";

/**
 * A "Ride there" link from another site. With nothing of the rider's own on
 * screen it goes to the place; with a plan or a ride open it only offers to,
 * and nothing is replaced until they tap.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { parseDestinationLink, withoutDestination, type DestinationLink } from "@/application/planner/destination-link";

export function useIncomingDestination() {
  return useState<DestinationLink | null>(() => (typeof window === "undefined" ? null : parseDestinationLink(window.location.search)));
}

export function useDestinationLink({ incoming, setIncoming, settled, restoring, hasPlan, riding, go }: {
  readonly incoming: DestinationLink | null;
  readonly setIncoming: (link: DestinationLink | null) => void;
  /** As rendered: whether the last ride has been read back. */
  readonly settled: boolean;
  /**
   * Asked of the store itself. A page's first render shows the store as the
   * server saw it, blank and not yet reading, which must not pass for "no plan".
   */
  readonly restoring: () => boolean;
  readonly hasPlan: () => boolean;
  readonly riding: () => Promise<boolean>;
  readonly go: (link: DestinationLink) => Promise<void>;
}) {
  const [offer, setOffer] = useState<DestinationLink | null>(null);
  const handled = useRef<DestinationLink | null>(null);

  // Read once, then off the address, so a reload is the plain home.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("to")) window.history.replaceState(null, "", withoutDestination(url.href));
  }, []);

  const take = useEffectEvent(async (link: DestinationLink) => {
    const open = await riding().catch(() => true);
    if (hasPlan() || open) setOffer(link);
    else {
      await go(link);
    }
    // Only now may the home plan rides of its own again.
    setIncoming(null);
  });
  const isRestoring = useEffectEvent(() => restoring());
  useEffect(() => {
    if (!settled || incoming === null || handled.current === incoming || isRestoring()) return;
    handled.current = incoming;
    void take(incoming);
  }, [settled, incoming]);

  return {
    offer,
    dismiss: (): void => setOffer(null),
    accept: (): void => {
      if (offer === null) return;
      setOffer(null);
      void go(offer);
    },
  };
}

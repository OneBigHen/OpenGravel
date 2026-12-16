"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { RIDE_FOCUS_PATH } from "@/application/ride-session/ride-focus-handoff";

/**
 * The phone map home's one pill. While a ride is still open it leads back to
 * that ride (a rider who left Ride had no way back from the map; QA 2026-12-16);
 * otherwise it opens the rides near the rider.
 */
export function RideHomeHint({ rideInProgress }: { readonly rideInProgress?: (() => Promise<boolean>) | undefined }) {
  const [riding, setRiding] = useState(false);
  useEffect(() => {
    if (rideInProgress === undefined) return;
    let live = true;
    // Re-ask when the rider comes back to the page or another tab ends the ride.
    const ask = (): void => {
      void rideInProgress().then((open) => { if (live) setRiding(open); }, () => { if (live) setRiding(false); });
    };
    ask();
    window.addEventListener("storage", ask);
    window.addEventListener("focus", ask);
    window.addEventListener("pageshow", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      live = false;
      window.removeEventListener("storage", ask);
      window.removeEventListener("focus", ask);
      window.removeEventListener("pageshow", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [rideInProgress]);
  return riding ? (
    <Link href={RIDE_FOCUS_PATH} className="og-near-rides" data-live="true" data-testid="back-to-ride">
      <span aria-hidden="true" className="og-near-rides__live" />
      Back to your ride
    </Link>
  ) : (
    <Link href="/explore" className="og-near-rides" data-testid="rides-near-you">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 17c3 0 3-10 6-10s3 10 6 10 3-6 6-6"/></svg>
      Rides near you
    </Link>
  );
}

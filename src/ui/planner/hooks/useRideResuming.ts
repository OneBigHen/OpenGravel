import { useEffect, useState } from "react";

/**
 * Whether the ride on the planner is the one already being ridden. A rider who
 * left the ride screen (Back, the map, a reload) and comes back to the same
 * ride must see a way back to it, not a fresh "Start ride": Start resumes that
 * session (PlannerClient `startRide`), so the button says so. Asked again when
 * the page is shown or focused, and when another tab ends the ride.
 */
export function useRideResuming(
  inProgress: ((rideId?: string) => Promise<boolean>) | undefined,
  rideId: string,
): boolean {
  const [answer, setAnswer] = useState<{ readonly rideId: string; readonly resuming: boolean } | null>(null);
  useEffect(() => {
    if (inProgress === undefined) return;
    let live = true;
    const ask = (): void => {
      void inProgress(rideId).then(
        (open) => { if (live) setAnswer({ rideId, resuming: open }); },
        () => { if (live) setAnswer({ rideId, resuming: false }); },
      );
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
  }, [inProgress, rideId]);
  // An answer about another ride is no answer: a new ride never inherits "resuming".
  return inProgress !== undefined && answer !== null && answer.rideId === rideId && answer.resuming;
}

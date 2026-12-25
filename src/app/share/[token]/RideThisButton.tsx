"use client";

import type { ShareSnapshot } from "@/domain/sharing/types";
import { useOpenSharedRide } from "./useOpenSharedRide";

export function RideThisButton({ snapshot, sourceId }: { readonly snapshot: ShareSnapshot; readonly sourceId: string }) {
  const { opening, message, open } = useOpenSharedRide(snapshot, sourceId);
  return (
    <>
      <button type="button" className="og-primary" data-testid="ride-this-shared" aria-busy={opening} disabled={opening} onClick={() => void open()}>
        {opening ? "Opening this ride…" : snapshot.miles === true ? "Build a ride around it" : "Ride this"}
      </button>
      {message === null ? null : <p className="og-planner__error" role="alert">{message}</p>}
    </>
  );
}

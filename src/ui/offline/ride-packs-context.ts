"use client";

/** The "Keep for no signal" service, for surfaces far below the client that builds it. */

import { createContext, useContext } from "react";

import type { RidePackService } from "@/application/offline/ride-pack";

const RidePacksContext = createContext<RidePackService | undefined>(undefined);

export const RidePacksProvider = RidePacksContext.Provider;

/** `undefined` where nothing can be kept (no provider above). */
export function useRidePacks(): RidePackService | undefined {
  return useContext(RidePacksContext);
}

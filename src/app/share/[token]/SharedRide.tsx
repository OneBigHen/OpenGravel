"use client";

import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";

import type { BasemapMode } from "@/application/map/map-host";
import type { ShareSnapshot } from "@/domain/sharing/types";

export interface SharedRideProps {
  readonly snapshot: ShareSnapshot;
  readonly token: string;
  readonly ownerShareId: string | null;
  readonly basemap: BasemapMode;
  readonly mapboxToken?: string;
  readonly assetBasePath?: string;
}

const SharedRidePage = dynamic(onDemand(() => import("./SharedRidePage").then((mod) => mod.SharedRidePage), "This ride needs a signal to open."));

/** One map and one sheet, the way the home shows a ride. */
export function SharedRide(ride: SharedRideProps) {
  return <SharedRidePage {...ride} />;
}

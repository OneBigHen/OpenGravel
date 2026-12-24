"use client";

import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";
import { type ReactNode } from "react";

import type { BasemapMode } from "@/application/map/map-host";
import type { ShareSnapshot } from "@/domain/sharing/types";
import { useUiLayout } from "@/ui/stores/ui-layout";

export interface SharedRideProps {
  readonly snapshot: ShareSnapshot;
  readonly token: string;
  readonly ownerShareId: string | null;
  readonly basemap: BasemapMode;
  readonly mapboxToken?: string;
  readonly assetBasePath?: string;
}

const SharedRidePage = dynamic(onDemand(() => import("./SharedRidePage").then((mod) => mod.SharedRidePage), "This ride needs a signal to open."));

/** The shared ride in the look this device uses: today's page, or the redesign's one map and one sheet. */
export function SharedRide({ children, ...ride }: SharedRideProps & { readonly children: ReactNode }) {
  const next = useUiLayout() === "next";
  return next ? <SharedRidePage {...ride} /> : children;
}

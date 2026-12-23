"use client";

import dynamic from "next/dynamic";
import { useEffect, type ReactNode } from "react";

import type { BasemapMode } from "@/application/map/map-host";
import type { ShareSnapshot } from "@/domain/sharing/types";
import { clearUiLayoutBoot, clearUiLayoutBootIfClassic, useUiLayout } from "@/ui/stores/ui-layout";

export interface SharedRideProps {
  readonly snapshot: ShareSnapshot;
  readonly token: string;
  readonly ownerShareId: string | null;
  readonly basemap: BasemapMode;
  readonly mapboxToken?: string;
  readonly assetBasePath?: string;
}

const SharedRidePage = dynamic(() => import("./SharedRidePage").then((mod) => mod.SharedRidePage));

/** The shared ride in the look this device uses: today's page, or the redesign's one map and one sheet. */
export function SharedRide({ children, ...ride }: SharedRideProps & { readonly children: ReactNode }) {
  const next = useUiLayout() === "next";
  useEffect(clearUiLayoutBootIfClassic, [next]);
  return next ? <SharedRidePage {...ride} /> : children;
}

/** A removed link has one page for both looks, so it only takes the boot mark off. */
export function PageDrawn() {
  useEffect(clearUiLayoutBoot, []);
  return null;
}

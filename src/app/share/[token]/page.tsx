import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";

import { assetBasePathFromEnv } from "@/app/asset-base-path";
import type { ShareSnapshot } from "@/domain/sharing/types";
import { resolveBasemapMode } from "@/infrastructure/map/basemap";
import { shareMetadata } from "@/server/sharing/share-metadata";
import { publicShareStore } from "@/server/sharing/public-share-store";
import { shareOwnerHash } from "@/server/sharing/public-share-handler";
import { AppBar } from "@/ui/nav/AppBar";
import { SharedRide } from "./SharedRide";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The link unfurls as the ride itself (src/server/sharing/share-metadata.ts). */
export async function generateMetadata({ params }: { readonly params: Promise<{ readonly token: string }> }): Promise<Metadata> {
  const result = publicShareStore().resolve((await params).token);
  return shareMetadata(result.state === "active" ? JSON.parse(result.output) as ShareSnapshot : null, process.env.NEXT_PUBLIC_MAPBOX_TOKEN);
}

export default async function SharedRidePage({ params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token;
  const store = publicShareStore();
  const result = store.resolve(token);
  if (result.state === "not-found") notFound();
  if (result.state === "revoked") return (
    <>
      <AppBar current="" />
      <main className="og-route-detail">
        <header className="og-route-detail__header">
          <div className="og-route-detail__heading">
            <p className="og-eyebrow">Shared ride</p>
            <h1>This link has been revoked</h1>
          </div>
        </header>
        <div className="og-route-detail__content">
          <p className="og-route-detail__summary">The owner removed this shared snapshot. Ask them for a new link.</p>
          <Link className="og-primary" href="/">Plan a ride</Link>
        </div>
      </main>
    </>
  );

  const snapshot = JSON.parse(result.output) as ShareSnapshot;
  const ownerId = store.ownedShareId(token, shareOwnerHash((await cookies()).get("og-share-owner")?.value));
  const mapboxToken = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
  const basemap = resolveBasemapMode(process.env.NEXT_PUBLIC_OGV_BASEMAP, {
    ...(process.env.NODE_ENV === undefined ? {} : { nodeEnv: process.env.NODE_ENV }),
    ci: process.env.CI !== undefined,
    ...(mapboxToken === undefined ? {} : { mapboxToken }),
  });

  return (
    <>
      <SharedRide snapshot={snapshot} token={token} ownerShareId={ownerId} basemap={basemap} assetBasePath={assetBasePathFromEnv(process.env)}
        {...(basemap === "mapbox" && mapboxToken !== undefined ? { mapboxToken } : {})} />
      <pre data-testid="public-share-payload" hidden>{result.output}</pre>
    </>
  );
}

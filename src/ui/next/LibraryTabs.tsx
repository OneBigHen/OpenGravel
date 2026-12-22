"use client";

import { useEffect } from "react";
import Link from "next/link";

import { formatDistance } from "@/application/planner/measurements";
import { clearUiLayoutBoot } from "@/ui/stores/ui-layout";

/**
 * The redesign's Library (`/?ui=next`): every ride in one place, in four tabs.
 * Rides and Things are today's Explore, Saved and Ridden are today's My rides;
 * the pages behind them are the same, so nothing they can do is lost.
 */
const TABS = [
  { id: "ride", label: "Rides", href: "/explore" },
  { id: "things", label: "Things", href: "/explore?lens=things" },
  { id: "planned", label: "Saved", href: "/rides?tab=saved" },
  { id: "recorded", label: "Ridden", href: "/rides?tab=ridden" },
] as const;

export type LibraryTab = (typeof TABS)[number]["id"];

export function LibraryTabs({ current, here, onSelect }: {
  readonly current: LibraryTab;
  /** The tabs this page draws itself; the others are links to the other page. */
  readonly here: readonly LibraryTab[];
  readonly onSelect: (tab: LibraryTab) => void;
}) {
  useEffect(clearUiLayoutBoot, []);
  return (
    <nav className="og-library-tabs" aria-label="Library" data-testid="library-tabs">
      {TABS.map((tab) => (
        <Link key={tab.id} href={tab.href} prefetch={false} aria-current={tab.id === current ? "page" : undefined}
          onClick={(event) => {
            if (!here.includes(tab.id) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onSelect(tab.id);
          }}>{tab.label}</Link>
      ))}
    </nav>
  );
}

/** A row's miles, lined up on the right so a list can be scanned by length. Nothing when nobody measured it. */
export function RowMiles({ meters, id }: { readonly meters: number | null | undefined; readonly id?: string }) {
  if (meters === null || meters === undefined || !Number.isFinite(meters) || meters <= 0) return null;
  const [number, ...unit] = formatDistance(meters).split(" ");
  return <span className="og-row-miles" id={id} data-testid="row-miles"><b>{number}</b> {unit.join(" ")}</span>;
}

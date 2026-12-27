"use client";

import Link from "next/link";

import { Icon } from "@/ui/next/icons";

/** The route page's first paint: the real page's own frame, held while the route's full line arrives. */
export function RouteDetailSkeleton() {
  return (
      <main id="main" className="og-next og-ride-page" data-layout="next" data-sheet="low" aria-busy="true">
        <header className="og-next__top"><Link className="og-next__round" href="/explore" aria-label="Back to the Library"><Icon name="back" /></Link></header>
        <section className="og-next__sheet og-ride-page__opening"><div className="og-next__grip"><i /></div>
          <div className="og-next__blank" role="status"><strong>Opening the ride…</strong><i /><i /></div></section>
      </main>
    );
}

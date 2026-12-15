"use client";

/**
 * One quiet line under a planned ride: the passport places its line passes that
 * the rider has not stamped yet. Fetched lazily and only after the ride is
 * drawn; any failure, or a ride that passes nothing new, draws nothing.
 */

import { useEffect, useState } from "react";

import type { LibraryServicePort } from "@/application/library/library-service";
import type { Coordinate } from "@/domain/ride/types";

import "./passport.css";
import { passportAlongLine } from "./passport-data";
import { plannedStampLine } from "./stamp-words";

export function PassportRideLine({ line, libraryService }: { readonly line: readonly Coordinate[]; readonly libraryService: Pick<LibraryServicePort, "listExploreRides"> | undefined }) {
  const [answer, setAnswer] = useState<{ readonly line: readonly Coordinate[]; readonly text: string | null } | null>(null);
  useEffect(() => {
    if (libraryService === undefined || line.length < 2 || typeof fetch !== "function") return;
    let cancelled = false;
    passportAlongLine(libraryService, line).then(
      (along) => { if (!cancelled) setAnswer({ line, text: along === null ? null : plannedStampLine(along.fresh) }); },
      () => { if (!cancelled) setAnswer({ line, text: null }); },
    );
    return () => { cancelled = true; };
  }, [line, libraryService]);
  // An answer for an earlier line is never shown beside a new one.
  if (answer === null || answer.line !== line || answer.text === null) return null;
  return <p className="og-passport-line" data-testid="passport-ride-line">{answer.text}</p>;
}

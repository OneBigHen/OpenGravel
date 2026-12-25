"use client";

import { useEffect, useState } from "react";

import { askRoads, roadsAskedAt } from "@/application/planner/road-gate";
import type { LineCheck } from "@/application/route-intelligence/line-check";
import { rememberRoadNews } from "@/ui/explore/library-road-news";
import type { Coordinate } from "@/domain/ride/types";

export type LineCheckState = LineCheck | "checking" | null;

/**
 * Today's closures and access rules for a ready-made ride's own line. `null`
 * is "nobody could tell" and reads as not checked, never as clear.
 */
export function useLineCheck(id: string, line: readonly Coordinate[], enabled: boolean): LineCheckState {
  const [answer, setAnswer] = useState<{ readonly id: string; readonly line: readonly Coordinate[]; readonly check: LineCheck | null } | null>(null);
  const asks = enabled && line.length >= 2;
  useEffect(() => {
    if (!asks) return;
    let live = true;
    void askRoads(line).then((roads) => { if (roads.answered && roads.check !== null) rememberRoadNews(id, roads.check, roadsAskedAt(line) ?? Date.now()); if (live) setAnswer({ id, line, check: roads.answered ? roads.check : null }); });
    return () => { live = false; };
  }, [asks, id, line]);
  if (!asks) return null;
  return answer?.id === id && answer.line === line ? answer.check : "checking";
}

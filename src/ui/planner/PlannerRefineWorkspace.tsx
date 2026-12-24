"use client";

import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";

/**
 * The workspace assembly for the controls that shape a planned ride.
 *
 * Each panel receives its current projection and typed actions from the
 * workspace controllers; this component owns only the Refine section layout.
 */

import { AvoidAreasPanel, type AvoidAreasPanelProps } from "@/ui/planner/AvoidAreasPanel";
import { RefineSection, refineSummary } from "@/ui/planner/RefineSection";
import type { RoadSpansPanelProps } from "@/ui/planner/RoadSpansPanel";
import type { SketchPanelProps } from "@/ui/planner/SketchPanel";
import type { StopsPanelProps } from "@/ui/planner/StopsPanel";

const RoadSpansPanel = dynamic(onDemand(() => import("./RoadSpansPanel").then((mod) => mod.RoadSpansPanel), "Road controls need a signal."), { loading: () => <p className="og-composer__reason" role="status">Loading road controls…</p> });

const SketchPanel = dynamic(onDemand(() => import("./SketchPanel").then((mod) => mod.SketchPanel), "Drawing needs a signal."), { loading: () => <p className="og-composer__reason" role="status">Loading drawing controls…</p> });

const StopsPanel = dynamic(onDemand(() => import("./StopsPanel").then((mod) => mod.StopsPanel), "Stop controls need a signal."), { loading: () => <p className="og-composer__reason" role="status">Loading stop controls…</p> });

export interface PlannerRefineWorkspaceProps {
  readonly forceOpen: boolean;
  readonly startOpen?: boolean;
  /** Lets the map show shaping handles only while this panel is open. */
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly summaryCounts: {
    readonly stops: number;
    readonly avoidAreas: number;
    readonly roadSpans: number;
    readonly sketch: boolean;
  };
  readonly stops: StopsPanelProps;
  readonly avoidAreas: AvoidAreasPanelProps;
  readonly roadSpans: RoadSpansPanelProps | null;
  readonly sketch: SketchPanelProps;
}

export function PlannerRefineWorkspace({
  forceOpen,
  startOpen,
  onExpandedChange,
  summaryCounts,
  stops,
  avoidAreas,
  roadSpans,
  sketch,
}: PlannerRefineWorkspaceProps) {
  return (
    <RefineSection forceOpen={forceOpen} startOpen={startOpen} summary={refineSummary(summaryCounts)} onExpandedChange={onExpandedChange}>
      <StopsPanel {...stops} />
      <AvoidAreasPanel {...avoidAreas} />
      {/*
       * A road span can only be selected against a route. Existing spans remain
       * visible before a route so their current authored intent stays reachable.
       */}
      {roadSpans === null ? null : <RoadSpansPanel {...roadSpans} />}
      {/*
       * The drawing toolbar stays visible for an armed sketch and a committed
       * sketch, where it is the control that removes the authored drawing.
       */}
      <SketchPanel {...sketch} />
    </RefineSection>
  );
}

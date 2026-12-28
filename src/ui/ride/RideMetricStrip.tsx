"use client";

/**
 * The ride instrument strip (RIDE-INSTRUMENT-STRIP §2, §12, §15): exactly three
 * slots, the same renderer for a guided ride, Record and Free Ride.
 *
 * It renders the strip model and nothing else; every value, unit, state and
 * spoken form was decided in `application/ride-metrics`. Each slot is a real
 * button. While the rider may customize (paused, or a fresh speed at or under
 * 5 mph) a tap opens the picker for that slot; while moving it does what the
 * slim strip always did — shows the ride controls — and never cycles metrics.
 */

import { useRef, type CSSProperties, type Ref } from "react";

import type { RideMetricStripModel } from "@/application/ride-metrics/strip";

import { readingFit } from "./reading-fit";

/** The reading's width, for the CSS that shrinks it to fit a narrow slot. */
function fitStyle(value: string, unit: string | null): CSSProperties {
  const fit = readingFit(value, unit);
  return { "--og-reading-em": fit.valueEm, "--og-reading-unit-em": fit.unitEm } as CSSProperties;
}

/** A gloved finger wobbles; this far across is meant. */
const SWIPE_PX = 36;

export interface RideMetricStripProps {
  readonly model: RideMetricStripModel;
  /** Moving (or not customizable) tap: the strip's usual "show the sheet". */
  readonly onShowControls: () => void;
  /** Stopped tap: open the picker for this slot. */
  readonly onChooseSlot: (index: number) => void;
  /** A swipe along the strip: the next page of readouts, or the one before. */
  readonly onTurnPage?: (step: 1 | -1) => void;
  /** The slot buttons, so focus can return to the one the picker came from. */
  readonly slotRef?: (index: number) => Ref<HTMLButtonElement>;
}

export function RideMetricStrip({ model, onShowControls, onChooseSlot, onTurnPage, slotRef }: RideMetricStripProps) {
  // OG-20: a slot waiting for its first reading is not drawn at all, so the
  // strip never shows a dash. The remaining slots split the width evenly.
  const visible = model.slots.filter((slot) => !slot.hidden);
  const columns = Math.max(1, visible.length);
  const swipe = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const swiped = useRef(false);
  const paged = onTurnPage !== undefined && model.pages > 1;
  return (
    <div
      className="og-ride-metrics"
      data-testid="ride-metric-strip"
      data-mode={model.mode}
      data-customizable={model.customizable ? "true" : "false"}
      data-preset={model.preset?.id ?? "custom"}
      data-slots={columns}
      style={{ "--og-ride-metric-slots": columns } as CSSProperties}
      role="group"
      aria-label="Ride readouts"
      onPointerDown={(event): void => { swiped.current = false; swipe.current = { x: event.clientX, y: event.clientY }; }}
      onPointerCancel={(): void => { swipe.current = null; }}
      onPointerUp={(event): void => {
        const from = swipe.current;
        swipe.current = null;
        if (!paged || from === null) return;
        const across = event.clientX - from.x;
        if (Math.abs(across) < SWIPE_PX || Math.abs(across) < Math.abs(event.clientY - from.y) * 1.5) return;
        // The tap that ends the swipe is not a tap on a readout.
        swiped.current = true;
        onTurnPage(across < 0 ? 1 : -1);
      }}
      onKeyDown={(event): void => {
        if (paged && (event.key === "ArrowRight" || event.key === "ArrowLeft")) onTurnPage(event.key === "ArrowRight" ? 1 : -1);
      }}
    >
      {visible.map((slot) => {
        const { reading } = slot;
        const over = model.overLimit && reading.id === "speed.current";
        const action = model.customizable ? "Change metric." : "Show ride controls.";
        return (
          <button
            key={slot.index}
            ref={slotRef?.(slot.index)}
            type="button"
            className="og-ride-metrics__slot"
            data-testid={`ride-metric-slot-${slot.index}`}
            data-metric={reading.id}
            data-state={reading.state}
            data-freshness={reading.freshness ?? undefined}
            data-over={over ? "true" : undefined}
            aria-label={`${slot.spokenValue}${over ? " Over the speed limit." : ""} ${action}`}
            onClick={(): void => {
              if (swiped.current) { swiped.current = false; return; }
              if (model.customizable) onChooseSlot(slot.index);
              else onShowControls();
            }}
          >
            <span
              className="og-ride-metrics__reading"
              aria-hidden="true"
              data-compact={reading.displayValue.length >= 4 || undefined}
              data-long={reading.displayValue.length > 5 ? "true" : undefined}
              style={fitStyle(reading.displayValue, reading.unit)}
            >
              <span className="og-ride-metrics__value" data-testid={`ride-metric-value-${slot.index}`}>
                {reading.displayValue}
              </span>
              {reading.unit === null ? null : (
                <span className="og-ride-metrics__unit">{reading.unit}</span>
              )}
            </span>
            <span className="og-ride-metrics__caption" aria-hidden="true">{slot.caption}</span>
          </button>
        );
      })}
      {!paged ? null : (
        <span className="og-ride-metrics__pages" aria-hidden="true" data-testid="ride-metric-pages">
          {Array.from({ length: model.pages }, (_, page) => <i key={page} data-on={page === model.page ? "true" : undefined} />)}
        </span>
      )}
    </div>
  );
}

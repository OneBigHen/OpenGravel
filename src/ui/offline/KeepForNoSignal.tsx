"use client";

/**
 * "Keep for no signal": the one switch on a saved ride (R3-7).
 *
 * On, it keeps the ride's map corridor, line, turns and surface on this phone.
 * It says "Kept, 31 MB" only after `rideIsKept` has found every tile; while it
 * works it shows how far it is, and a full phone or a failed tile says so and
 * the switch goes back off. Nothing here says "offline" unless that is true.
 */

import { useEffect, useRef, useState } from "react";

import { formatKeptSize, onKeptTurns, type RidePackService } from "@/application/offline/ride-pack";
import { LayerSwitch } from "@/ui/layers/LayerSwitch";

import "./keep-for-no-signal.css";

type KeepState =
  | { readonly kind: "checking" }
  | { readonly kind: "off"; readonly message: string | null }
  | { readonly kind: "keeping"; readonly percent: number; readonly left?: "turns" | "ways" | undefined }
  | { readonly kind: "kept"; readonly bytes: number; readonly turns: boolean; readonly waysHome?: number | undefined; readonly stops?: number | undefined };

export interface KeepForNoSignalProps {
  readonly rideId: string;
  readonly service: RidePackService;
  /** Told when the ride becomes kept or stops being kept. */
  readonly onChange?: () => void;
}

function keptWords(turns: boolean, waysHome: number, stops: number): string {
  const extra = [
    ...(!turns || waysHome === 0 ? [] : [waysHome === 1 ? "an early way home" : `${waysHome} early ways home`]),
    ...(stops === 0 ? [] : [stops === 1 ? "a gas or food stop" : `${stops} gas and food stops`]),
  ];
  const parts = ["map", "track", ...(turns ? ["turns"] : []), ...extra];
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}${turns ? "" : ", no turns yet"}`;
}

export function KeepForNoSignal({ rideId, service, onChange }: KeepForNoSignalProps) {
  const [state, setState] = useState<KeepState>({ kind: "checking" });
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    const stopListening = onKeptTurns(() => {
      void service.keptRides().then((rides) => {
        const summary = rides.find((ride) => ride.rideId === rideId);
        if (live && summary !== undefined) setState((now) => (now.kind === "kept" ? { ...now, turns: summary.turns, waysHome: summary.waysHome, stops: summary.stops } : now));
      }, () => undefined);
    });
    void (async () => {
      const kept = await service.rideIsKept(rideId);
      if (!live) return;
      if (!kept) { setState({ kind: "off", message: null }); return; }
      const summary = (await service.keptRides()).find((ride) => ride.rideId === rideId);
      if (live) setState(summary === undefined ? { kind: "off", message: null } : { kind: "kept", bytes: summary.bytes, turns: summary.turns, waysHome: summary.waysHome, stops: summary.stops });
    })();
    return () => {
      live = false;
      stopListening();
      abort.current?.abort();
    };
  }, [rideId, service]);

  const toggle = async (): Promise<void> => {
    if (state.kind === "checking") return;
    if (state.kind === "keeping") {
      abort.current?.abort();
      return;
    }
    if (state.kind === "kept") {
      await service.dropRide(rideId).catch(() => undefined);
      setState({ kind: "off", message: null });
      onChange?.();
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setState({ kind: "keeping", percent: 0 });
    const outcome = await service.keepRide(rideId, {
      signal: controller.signal,
      onProgress: ({ done, total, turnsLeft, waysLeft }) => setState({ kind: "keeping", percent: total === 0 ? 0 : Math.floor((done / total) * 100), left: turnsLeft === true ? "turns" : waysLeft === true ? "ways" : undefined }),
    });
    const kept = outcome.status === "kept" && (await service.rideIsKept(rideId));
    // Tapped again while it was looked over: that tap meant stop.
    if (outcome.status === "kept" && controller.signal.aborted) await service.dropRide(rideId).catch(() => undefined);
    abort.current = null;
    if (kept && outcome.status === "kept" && !controller.signal.aborted) {
      setState({ kind: "kept", bytes: outcome.bytes, turns: outcome.turns, waysHome: outcome.waysHome, stops: outcome.stops });
    } else {
      setState({ kind: "off", message: outcome.status === "failed" && outcome.reason !== "cancelled" ? outcome.message : null });
    }
    onChange?.();
  };

  const on = state.kind === "kept" || state.kind === "keeping";
  const detail =
    state.kind === "kept" ? `Kept, ${formatKeptSize(state.bytes)}: ${keptWords(state.turns, state.waysHome ?? 0, state.stops ?? 0)}`
      : state.kind === "keeping" ? (state.left === "turns" ? "Map and track saved. Getting the turns…" : state.left === "ways" ? "Map and turns saved. Looking for early ways home…" : `Keeping… ${state.percent}%`)
        : state.kind === "off" ? state.message
          : null;

  return (
    <div className="og-keep" data-testid={`keep-no-signal-${rideId}`} data-state={state.kind}>
      <button
        type="button"
        className="og-keep__row"
        role="switch"
        aria-checked={on}
        disabled={state.kind === "checking"}
        data-testid={`keep-no-signal-toggle-${rideId}`}
        onClick={() => void toggle()}
      >
        <span className="og-keep__label">Keep for no signal</span>
        <LayerSwitch on={on} />
      </button>
      {detail === null ? null : (
        <p
          className="og-keep__detail"
          data-testid={`keep-no-signal-status-${rideId}`}
          data-tone={state.kind === "off" ? "error" : undefined}
          role="status"
          aria-live="polite"
        >
          {detail}
        </p>
      )}
    </div>
  );
}

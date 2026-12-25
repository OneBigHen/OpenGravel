import { useEffect, useRef } from "react";

import type { KeepableStretch, KeptVerdict } from "@/application/planner/keep-stretch";
import { milesWords } from "@/application/planner/surface-facts";
import type { MovingEnds } from "@/ui/next/useKeepStretch";

/** How a ride stands to the kept road, on its card. */
export const KEPT_SHORT = { kept: "keeps it", partly: "keeps part", lost: "leaves it out", unknown: "not checked" } as const;

/** The same, said in full for the ride being looked at; `null` when it keeps all of it. */
export function keptWarning(verdict: KeptVerdict | undefined, name: string): string | null {
  if (verdict === undefined || verdict.verdict === "kept") return null;
  if (verdict.verdict === "unknown") return `Could not check ${name}`;
  if (verdict.verdict === "lost") return `Leaves out ${name}`;
  // All of its miles and still not kept: they are ridden the other way.
  return verdict.coveredMeters >= verdict.totalMeters * 0.9 ? `Takes ${name} the other way` : `Keeps ${milesWords(verdict.coveredMeters)} of ${milesWords(verdict.totalMeters)} mi of ${name}`;
}

/** One tap to hold on to the best road of this ride, and the same place to change it after. */
export function KeepChip({ kept, suggested, focused, onKeep, onOpen }: {
  readonly kept: { readonly name: string; readonly meters: number } | null;
  readonly suggested: KeepableStretch | null;
  /** Its ends were just being moved: the keyboard comes back to where it left. */
  readonly focused: boolean;
  readonly onKeep: () => void;
  readonly onOpen: () => void;
}) {
  const chip = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (focused) chip.current?.focus({ preventScroll: true }); }, [focused]);
  if (kept !== null) {
    return <button ref={chip} type="button" className="og-next__keep" data-testid="next-kept" data-kept="true" aria-label={`Road to keep: ${kept.name}, ${milesWords(kept.meters)} miles. Change it`} onClick={onOpen}><i aria-hidden="true" /><span>{kept.name}</span><b>{milesWords(kept.meters)} mi</b></button>;
  }
  if (suggested === null) return null;
  return <button ref={chip} type="button" className="og-next__keep" data-testid="next-keep" onClick={onKeep}><i aria-hidden="true" /><span>Keep {suggested.name}</span><b>{milesWords(suggested.toMeters - suggested.fromMeters)} mi</b></button>;
}

/** Where the kept road starts and ends, moved along the ride. */
export function KeptEnds({ ends, name, unsaved, onMove, onSettle, onDone, onLetGo }: {
  readonly ends: MovingEnds;
  readonly name: string;
  /** The last Done did not take. */
  readonly unsaved: boolean;
  readonly onMove: (end: "from" | "to", at: number) => void;
  /** A finger came off: the map can show it whole again. */
  readonly onSettle: () => void;
  readonly onDone: () => void;
  readonly onLetGo: () => void;
}) {
  const first = useRef<HTMLInputElement | null>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const moved = (now: number, was: number): string => {
    const by = Math.abs(now - was);
    return by < 80 ? "" : `${milesWords(by)} mi ${now < was ? "earlier" : "later"}`;
  };
  const row = (end: "from" | "to", label: string, at: number, was: number) => (
    <label><span>{label}<small>{moved(at, was)}</small></span>
      <input ref={end === "from" ? first : undefined} type="range" data-testid={`next-kept-${end}`} min={Math.round(ends.least)} max={Math.round(ends.most)} step={100} value={Math.round(at)}
        aria-valuetext={`${milesWords(at - ends.least)} miles along${moved(at, was) === "" ? "" : `, ${moved(at, was)}`}`}
        onChange={(event) => onMove(end, Number(event.currentTarget.value))} onPointerDown={(event) => event.stopPropagation()} onPointerUp={onSettle} onKeyUp={onSettle} /></label>
  );
  return (
    <div className="og-next__ends" role="group" aria-label={`Where ${name} starts and ends`} data-testid="next-kept-ends">
      <strong>{name}<small data-testid="next-kept-length">{milesWords(ends.toMeters - ends.fromMeters)} mi</small></strong>
      {row("from", "Starts", ends.fromMeters, ends.was[0])}
      {row("to", "Ends", ends.toMeters, ends.was[1])}
      {unsaved ? <p className="og-next__problem" role="alert">That did not save. Tap Done to try again.</p> : null}
      <div><button type="button" className="og-next__second" data-testid="next-let-go" onClick={onLetGo}>Let it go</button>
        <button type="button" className="og-next__go" data-testid="next-kept-done" onClick={onDone}>Done</button></div>
    </div>
  );
}

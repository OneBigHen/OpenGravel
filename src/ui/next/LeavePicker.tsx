"use client";

import { useState } from "react";

import { clockWords, dayWords, fromLocalField, nextMorning, toLocalField } from "@/application/planner/leave-time";

/** When to leave: now, in the morning, or a time of the rider's own. `null` is now. */
export function LeavePicker({ name, legend, leaveAt, settle = false, onChange }: {
  /** Radio group name: two pickers never share one. */
  readonly name: string;
  readonly legend: string;
  readonly leaveAt: string | null;
  /** Wait until the rider has finished with the time field: each change plans the ride again. */
  readonly settle?: boolean;
  readonly onChange: (leaveAt: string | null) => void;
}) {
  // Read once: the choices must not move under a thumb at the turn of a minute.
  const [nowMs] = useState(() => Date.now());
  const morning = nextMorning(nowMs);
  const [own, setOwn] = useState(leaveAt !== null && leaveAt !== morning);
  const [field, setField] = useState(() => toLocalField(leaveAt ?? morning));
  // A time already gone is refused out loud, not quietly planned as "now" under a field that still shows it (#516).
  const [past, setPast] = useState(false);
  const pick = (value: string): void => {
    const at = fromLocalField(value);
    if (at === null) return;
    const gone = Date.parse(at) <= Date.now();
    setPast(gone);
    if (!gone && at !== leaveAt) onChange(at);
  };
  return (
    <fieldset className="og-next__choices" data-kind="leave">
      <legend>{legend}</legend>
      <label><input type="radio" name={name} checked={!own && leaveAt === null} onChange={() => { setOwn(false); setPast(false); onChange(null); }} /><span><strong>Now</strong></span></label>
      <label><input type="radio" name={name} checked={!own && leaveAt === morning} onChange={() => { setOwn(false); setPast(false); onChange(morning); }} />
        <span><strong>{dayWords(morning, nowMs)}</strong>{clockWords(morning)}</span></label>
      <label><input type="radio" name={name} checked={own} onChange={() => { setOwn(true); if (!settle) pick(field); }} /><span><strong>Later</strong>Pick a time</span></label>
      {own ? <input type="datetime-local" className="og-next__when" aria-label="Leave at" data-testid={`${name}-time`} value={field} min={toLocalField(new Date(nowMs).toISOString())}
        onChange={(event) => { setField(event.target.value); if (!settle) pick(event.target.value); }} onBlur={() => pick(field)} aria-invalid={past || undefined} aria-describedby={past ? `${name}-past` : undefined} /> : null}
      {own && past ? <p className="og-next__problem" role="alert" id={`${name}-past`} data-testid={`${name}-past`}>Pick a time after now.</p> : null}
    </fieldset>
  );
}

"use client";

import { useEffect, useRef } from "react";

import { METERS_PER_MILE } from "@/application/planner/measurements";
import type { WayAround } from "@/application/planner/ride-around";
import { noticeText, stoppingNotices, type LineNotice } from "@/application/route-intelligence/line-check";
import { Icon } from "@/ui/next/icons";
import type { AroundState, GateQuestion } from "@/ui/next/useRoadGate";

const SHOWN = 4;

/** "adds 1.4 mi, 3 min", "0.9 mi shorter" or "about the same length". */
export function aroundCost({ addedMeters, addedSeconds }: WayAround): string {
  const miles = addedMeters / METERS_PER_MILE;
  if (Math.abs(miles) < 0.15) return "about the same length";
  if (miles < 0) return `${Math.abs(miles).toFixed(1)} mi shorter`;
  const minutes = Math.round(addedSeconds / 60);
  return `adds ${miles.toFixed(1)} mi${minutes < 1 ? "" : `, ${minutes} min`}`;
}

function titleOf(notices: readonly LineNotice[]): string {
  const banned = notices.filter(({ code }) => code === "access-prohibited").length;
  if (banned === notices.length) return "Motorcycles not allowed";
  return notices.length === 1 ? "A road is closed" : "Closed roads ahead";
}

/** What stands in the way of this ride, asked once, right when the rider presses Start. */
export function RoadGate({ question, around }: { readonly question: GateQuestion; readonly around: AroundState }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }, []);
  const { check, noSignal, answer } = question;
  const unasked = check === null && noSignal;
  const notices = check === null ? [] : stoppingNotices(check);
  const no = (): void => answer(false);
  return (
    <dialog ref={ref} className="og-next__ask" aria-labelledby="og-road-gate-title" data-testid="road-gate"
      onCancel={(event) => { event.preventDefault(); no(); }} onClick={(event) => { if (event.target === event.currentTarget) no(); }}>
      <div className="og-next__ask-body">
        <h2 id="og-road-gate-title" tabIndex={-1} autoFocus>{check === null ? "Roads not checked" : titleOf(notices)}</h2>
        {check === null ? <p className="og-next__told">{unasked ? "No signal, so nobody could be asked about closures. The ride may be fine, but it is not checked." : "Nobody answered about closures. The ride may be fine, but it is not checked."}</p> : (
          <div className="og-truth">
            {notices.slice(0, SHOWN).map((notice) => (
              <p key={notice.message} className="og-truth__line"><span className="og-truth__dot" data-tone="bad" aria-hidden="true" /><span className="og-truth__text">{noticeText(notice)}</span></p>
            ))}
            {notices.length > SHOWN ? <p className="og-next__told">And {notices.length - SHOWN} more.</p> : null}
          </div>
        )}
        {unasked ? <button type="button" className="og-next__go" data-testid="road-gate-anyway" onClick={() => answer(true)}>Start anyway</button>
          : check === null ? <button type="button" className="og-next__go" data-testid="road-gate-again" onClick={() => answer("again")}>Check again</button>
          : around === undefined ? <button type="button" className="og-next__go" disabled>Looking for a way around…</button>
          : around === null ? <p className="og-next__told" role="status" data-testid="road-gate-none">No open way around was found.</p>
          : <button type="button" className="og-next__go" data-testid="road-gate-around" onClick={() => answer(around)}><span>Go around</span><small>{aroundCost(around)}, checked just now</small></button>}
        <div className="og-next__also">
          {unasked ? <button type="button" data-testid="road-gate-again" onClick={() => answer("again")}><Icon name="other" />Check again</button>
            : <button type="button" data-testid="road-gate-anyway" onClick={() => answer(true)}><Icon name="ride" />Start anyway</button>}
          <button type="button" data-testid="road-gate-no" onClick={no}><Icon name="back" />Not now</button>
        </div>
      </div>
    </dialog>
  );
}

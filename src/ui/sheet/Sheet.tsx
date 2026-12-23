"use client";

import { useEffect, useRef, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from "react";

import { atTop, listenForPull, TAP_PX, TOUCH } from "@/ui/sheet/touch-pull";

export type SheetDetent = "peek" | "half" | "full";
export interface SheetProps extends Omit<ComponentPropsWithoutRef<"section">, "onToggle" | "children"> {
  readonly label: string;
  readonly detent: SheetDetent;
  readonly onToggle: () => void;
  readonly onStep: (direction: "up" | "down") => void;
  /** A drag lands on the height nearest where it was let go (or the next one, on a flick). */
  readonly onSnap?: ((detent: SheetDetent) => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  /** Non-modal: the map stays reachable. Focus is moved only for a new surface. */
  readonly focusKey?: string | undefined;
  readonly head?: ReactNode;
  readonly handleContent?: ReactNode;
  readonly handleLabel?: string;
  readonly headRef?: RefObject<HTMLDivElement | null>;
  readonly bodyRef?: RefObject<HTMLDivElement | null>;
  readonly bodyId?: string;
  /**
   * The action that ends the rail, outside the scrolling body: the commitment
   * and its one-line reason stay in view however tall the options above grow
   * (desktop rail). The phone sheet keeps the action inside its body, where the
   * detents and the sticky footer already hold it.
   */
  readonly foot?: ReactNode;
  /** Desktop rail keeps its established labels/layout while sharing controls. */
  readonly rail?: boolean;
  readonly children: ReactNode;
}

const TYPES = "input, textarea, select, [contenteditable]";

export function Sheet({ label, detent, onToggle, onStep, onSnap, onDismiss, focusKey, head, handleContent,
  handleLabel, headRef, bodyRef, bodyId = "og-sheet-body", foot, rail = false, children, className = "", ...attributes }: SheetProps) {
  const root = useRef<HTMLElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; id: number; height: number; active: boolean; lastY: number; lastT: number; velocity: number } | null>(null);
  const swallowed = useRef(false);
  const ownBody = useRef<HTMLDivElement | null>(null);
  const previous = useRef(detent);
  useEffect(() => {
    if (focusKey === undefined) return;
    const invoker = document.activeElement;
    (root.current?.querySelector<HTMLElement>("[data-sheet-focus], h2[tabindex], button:not(.og-sheet__handle)") ?? handle.current)?.focus({ preventScroll: true });
    return () => { if (invoker instanceof HTMLElement && invoker.isConnected) invoker.focus({ preventScroll: true }); };
  }, [focusKey]);
  useEffect(() => {
    if (previous.current !== detent && detent === "peek" && root.current?.contains(document.activeElement)) {
      handle.current?.focus({ preventScroll: true });
    }
    previous.current = detent;
  }, [detent]);
  // Below full the details start from their top again: Start and the numbers come first.
  useEffect(() => {
    if (rail || detent === "full") return;
    const body = ownBody.current;
    for (const each of body === null ? [] : [body, ...body.children]) if (each.scrollTop > 0) each.scrollTop = 0;
  }, [detent, rail]);
  const resetDrag = () => {
    drag.current = null;
    root.current?.removeAttribute("data-dragging");
    root.current?.style.removeProperty("--og-sheet-drag-h");
  };
  const startDrag = (id: number, x: number, y: number, at: number): void => {
    drag.current = { x, y, id, height: root.current?.getBoundingClientRect().height ?? 0, active: false, lastY: y, lastT: at, velocity: 0 };
  };
  /** Follows the finger; true once the press has become a drag. */
  const moveDrag = (x: number, y: number, at: number): boolean => {
    const start = drag.current;
    if (start === null) return false;
    const dy = y - start.y;
    const first = !start.active;
    if (first) {
      if (Math.abs(dy) <= 6) return false;
      // A sideways swipe belongs to a chip row, not the sheet.
      if (Math.abs(x - start.x) > Math.abs(dy)) { drag.current = null; return false; }
      start.active = true;
    }
    start.velocity = (y - start.lastY) / Math.max(1, at - start.lastT);
    start.lastY = y; start.lastT = at;
    if (!rail) {
      root.current?.setAttribute("data-dragging", "true");
      root.current?.style.setProperty("--og-sheet-drag-h", `${Math.max(96, Math.min(window.innerHeight - 72, start.height - dy))}px`);
    }
    return first;
  };
  /** Lets go: true when it was a swipe and not a tap. */
  const endDrag = (x: number, y: number): boolean => {
    const start = drag.current; resetDrag();
    if (start === null) return false;
    const dy = y - start.y;
    // A finger slips on a tap: that is still a tap.
    if (Math.abs(dy) < TAP_PX && Math.abs(x - start.x) < TAP_PX) return false;
    // A release far from the press is a swipe even when no move was reported.
    if (!start.active && (Math.abs(dy) < 36 || Math.abs(x - start.x) > Math.abs(dy))) return false;
    // A flick or a short swipe goes one height; a long drag lands where it was let go.
    const flick = start.active && Math.abs(start.velocity) > 0.45;
    if (onSnap === undefined || rail || flick || Math.abs(dy) < 160) {
      if (flick || Math.abs(dy) >= 36) onStep((flick ? start.velocity : dy) < 0 ? "up" : "down");
      return true;
    }
    const share = (start.height - dy) / window.innerHeight;
    onSnap(share > 0.66 ? "full" : share > 0.3 ? "half" : "peek");
    return true;
  };
  // Full: a pull down from the top of the details brings the sheet down, like Google Maps.
  const pull = useRef({ full: false, start: startDrag, move: moveDrag, end: endDrag });
  useEffect(() => { pull.current = { full: !rail && detent === "full", start: startDrag, move: moveDrag, end: endDrag }; });
  useEffect(() => {
    const body = ownBody.current;
    if (body === null) return;
    return listenForPull(body, {
      takes: (target) => (pull.current.full && atTop(target, body) && !(target instanceof Element && target.closest(TYPES) !== null) ? "down" : null),
      begin: (x, y, at) => pull.current.start(TOUCH, x, y, at),
      follow: (x, y, at) => { pull.current.move(x, y, at); },
      end: () => { const now = drag.current; if (now !== null) pull.current.end(now.x, now.lastY); },
    });
  }, []);
  return <section {...attributes} ref={root} role="dialog" aria-label={label}
    className={`og-shared-sheet ${className}`} data-sheet-detent={detent} data-detent={attributes["data-detent" as keyof typeof attributes] ?? detent}
    data-sheet-rail={rail ? "true" : undefined}
    /*
      Drag like Google Maps' sheet: from the grab bar or the head anywhere, and
      on a phone from the body too while it is not the full sheet (the body
      scrolls only when full, and a pull from its top is listenForPull's). The sheet follows the finger; on release it
      lands on the nearest height, or the next one in the flick's direction.
    */
    onPointerDown={(event) => {
      const element = event.target instanceof Element ? event.target : null;
      const inHandle = element?.closest(".og-sheet__handle") != null;
      const inHead = element?.closest(".og-sheet__head") != null;
      if (rail ? !inHead || event.pointerType === "mouse" && !inHandle : event.pointerType === "mouse" && !inHandle) return;
      if (!inHead && (detent === "full" || element?.closest(TYPES) != null)) return;
      startDrag(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    }}
    onPointerMove={(event) => {
      if (drag.current?.id !== event.pointerId) return;
      if (moveDrag(event.clientX, event.clientY, event.timeStamp)) root.current?.setPointerCapture?.(event.pointerId);
    }}
    onPointerUp={(event) => {
      if (drag.current?.id !== event.pointerId || !endDrag(event.clientX, event.clientY)) return;
      swallowed.current = true;
      window.setTimeout(() => { swallowed.current = false; }, 0);
    }}
    onPointerCancel={(event) => { if (drag.current?.id === event.pointerId) resetDrag(); swallowed.current = false; }}
    onClickCapture={(event) => {
      if (!swallowed.current) return;
      swallowed.current = false; event.preventDefault(); event.stopPropagation();
    }}
    onKeyDown={(event) => {
      attributes.onKeyDown?.(event);
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A dialog opened from the sheet takes its own Escape: one press, one step back.
      if (event.target instanceof Element && event.target.closest("[aria-modal]") !== null) return;
      event.preventDefault(); event.stopPropagation();
      if (onDismiss) onDismiss(); else onStep("down");
    }}>
    <div className="og-sheet__head" data-testid="sheet-head" ref={headRef}>
      <button ref={handle} type="button" className="og-sheet__handle" data-testid="sheet-handle" data-detent={attributes["data-detent" as keyof typeof attributes] ?? detent}
        aria-expanded={rail ? detent === "full" : detent !== "peek"} aria-controls={bodyId}
        aria-label={handleLabel ?? `${label}: ${detent}. ${detent === "full" ? "Collapse to peek" : detent === "half" ? "Expand fully" : "Expand to half"}`}
        onClick={onToggle} onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Home" || event.key === "End") {
            event.preventDefault();
            onStep(event.key === "ArrowUp" || event.key === "End" ? "up" : "down");
          }
        }}>{handleContent}</button>
      {head}
    </div>
    <div className="og-sheet__body" id={bodyId} data-testid="sheet-scroll" ref={(element) => { ownBody.current = element; if (bodyRef) bodyRef.current = element; }}>{children}</div>
    {foot === undefined ? null : <div className="og-sheet__foot" data-testid="sheet-foot">{foot}</div>}
  </section>;
}

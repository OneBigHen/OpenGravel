"use client";

/**
 * A line over the map that offers one step back. It is an offer, not a question:
 * the X or a swipe puts it away, and left alone it goes by itself.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import { Icon } from "@/ui/next/icons";

/** Long enough to read, reach for and tap; short enough not to follow the rider around. */
export const PASSING_MS = 12_000;
/** A swipe this far is meant. */
const SWIPED_PX = 44;
/** Less than this is a finger that shook on a tap. */
const TAP_PX = 8;

export function PassingNote({ children, onGone, waiting = false, ...rest }: {
  readonly children: ReactNode;
  readonly onGone: () => void;
  /** Rides are still on their way: it stays until they are here. */
  readonly waiting?: boolean;
  readonly role?: "status";
  readonly "data-testid"?: string;
}) {
  const from = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const moved = useRef(false);
  const [shift, setShift] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const gone = useRef(onGone);
  useEffect(() => { gone.current = onGone; });
  const held = waiting || shift !== null;
  useEffect(() => {
    if (held) return undefined;
    const timer = setTimeout(() => gone.current(), PASSING_MS);
    return () => clearTimeout(timer);
  }, [held]);
  const letGo = (): void => { from.current = null; setShift(null); };

  return (
    <div {...rest} className="og-next__resume og-next__said"
      style={shift === null ? undefined : { transform: `translate(${shift.x}px, ${shift.y}px)`, opacity: Math.max(0.3, 1 - Math.hypot(shift.x, shift.y) / 160) }}
      onPointerDown={(event) => { from.current = { x: event.clientX, y: event.clientY }; moved.current = false; }}
      onPointerMove={(event) => {
        if (from.current === null) return;
        // Sideways either way, or up and off the screen.
        const [x, y] = [event.clientX - from.current.x, Math.min(0, event.clientY - from.current.y)];
        if (!moved.current && Math.hypot(x, y) < TAP_PX) return;
        if (!moved.current) event.currentTarget.setPointerCapture?.(event.pointerId);
        moved.current = true;
        setShift(Math.abs(x) >= -y ? { x, y: 0 } : { x: 0, y });
      }}
      onPointerUp={() => { const far = shift !== null && Math.hypot(shift.x, shift.y) >= SWIPED_PX; letGo(); if (far) onGone(); }}
      onPointerCancel={letGo}
      onClickCapture={(event) => { if (!moved.current) return; moved.current = false; event.preventDefault(); event.stopPropagation(); }}>
      {children}
      <button type="button" className="og-next__away" aria-label="Dismiss" data-testid="next-note-away" onClick={onGone}><Icon name="remove" /></button>
    </div>
  );
}

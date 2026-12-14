"use client";

import { createContext, useContext, useLayoutEffect, useRef } from "react";

// The frame owns visibility. The sheet stays mounted to preserve the rider's
// scroll position and choices while the map uses the space above Show ride.
export const PhoneMapFocus = createContext<{
  active: boolean;
  setActive: (active: boolean) => void;
} | null>(null);

export function FullMapButton() {
  const focus = useContext(PhoneMapFocus);
  const opener = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const active = focus?.active;
  useLayoutEffect(() => {
    if (active === true || !opened.current) return;
    opened.current = false;
    // The sheet is visible again. Return keyboard and assistive focus without
    // disturbing the rider's scroll position.
    if (active === false) opener.current?.focus({ preventScroll: true });
  }, [active]);
  if (!focus) return null;
  return <button ref={opener} type="button" className="og-phone-summary__icon" aria-label="Full map" title="Full map"
    onClick={() => { opened.current = true; focus.setActive(true); }}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5" />
    </svg>
  </button>;
}

export function ShowRideButton() {
  const focus = useContext(PhoneMapFocus);
  if (!focus?.active) return null;
  return <button type="button" autoFocus className="og-chip og-show-ride" onClick={() => focus.setActive(false)}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m5 16 7-7 7 7" /></svg>
    Show ride
  </button>;
}

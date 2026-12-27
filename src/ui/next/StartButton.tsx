"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Start comes up exactly where "Find rides near me" stood, as soon as rides
 * arrive. A tap aimed at that button must not set off a ride, so Start takes
 * no taps until it has been there long enough to be seen.
 */
export const START_SEEN_MS = 700;

export function StartButton({ disabled, onPress, children }: { readonly disabled: boolean; readonly onPress: () => void; readonly children: ReactNode }) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSeen(true), START_SEEN_MS);
    return () => clearTimeout(timer);
  }, []);
  return <button type="button" className="og-next__go" data-testid="start-ride" disabled={disabled || !seen} onClick={onPress}>{children}</button>;
}

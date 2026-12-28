/**
 * Whether the ride map stands its hills up (3D terrain).
 *
 * It costs a phone about 300 MB, and iOS closes a page that passes 2 GB, so it
 * starts on only where there is room to spare: the iPhone 16 Pro and later, told
 * by their screen, which no earlier iPhone has. Everywhere else the rider can turn
 * it on in the Menu. If the page is closed under the rider while the hills are up,
 * the next opening leaves them flat until the rider asks again: a ride that
 * reopens itself over and over is worse than a flat one.
 */

import { useCallback, useEffect, useState } from "react";

const CHOICE_KEY = "ogv.ride-3d.v1";
const OPEN_KEY = "ogv.ride-3d.open";
/** CSS points, upright: 16 Pro and 17 (Pro), Air, 16 and 17 Pro Max. */
const ROOMY_IPHONES = ["402x874", "420x912", "440x956"];
/** A page closed longer ago than this was not closed by the hills. */
const RECENT_MS = 10 * 60_000;

export function roomyIphone(width: number, height: number, pixelRatio: number): boolean {
  return pixelRatio === 3 && ROOMY_IPHONES.includes(`${Math.min(width, height)}x${Math.max(width, height)}`);
}

function read(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null): void {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* A convenience: a private window just forgets. */ }
}

function startsOn(): boolean {
  const opened = Number(read(OPEN_KEY));
  if (opened > 0 && Date.now() - opened < RECENT_MS) { write(CHOICE_KEY, "off"); write(OPEN_KEY, null); return false; }
  const choice = read(CHOICE_KEY);
  return choice === null ? roomyIphone(window.screen.width, window.screen.height, window.devicePixelRatio) : choice === "on";
}

export function useRideTerrain(): readonly [boolean, () => void] {
  const [on, setOn] = useState(false);
  // After the first paint: the server cannot know the phone.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setOn(startsOn()); }, []);
  useEffect(() => {
    if (!on) return;
    // Stamped while the hills are on screen, cleared on every orderly way out; a closed page clears nothing.
    const stamp = (): void => write(OPEN_KEY, document.visibilityState === "visible" ? String(Date.now()) : null);
    const clear = (): void => write(OPEN_KEY, null);
    stamp();
    const timer = setInterval(stamp, 60_000);
    document.addEventListener("visibilitychange", stamp);
    window.addEventListener("pagehide", clear);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", stamp); window.removeEventListener("pagehide", clear); clear(); };
  }, [on]);
  const toggle = useCallback((): void => { setOn((before) => { write(CHOICE_KEY, before ? "off" : "on"); return !before; }); }, []);
  return [on, toggle];
}

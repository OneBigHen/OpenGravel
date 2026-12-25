import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

import type { MapIntent } from "@/application/map/types";
import { hasSidePanel } from "@/ui/planner/usePhonePlanner";
import { atTop, listenForPull, TAP_PX, TOUCH } from "@/ui/sheet/touch-pull";

export type SheetLevel = "low" | "mid" | "full";
const LEVELS: readonly SheetLevel[] = ["low", "mid", "full"];
const SLOP_PX = 7;
const THROW_MS = 180;

interface Drag { readonly id: number; readonly x: number; readonly y: number; readonly from: number; live: boolean; top: number; last: number; at: number; speed: number }

/** A finger put on the map and lifted, on a ride or beside it. */
export const isMapTap = (intent: MapIntent): boolean => intent.type === "map-click" || intent.type === "object-click" || intent.type === "overlap-click";

/**
 * The one sheet over the map: three heights, moved with a finger. The height is
 * written to `--og-next-y` while a finger is down, so React renders only when
 * the sheet comes to rest.
 */
export function useRideSheet(onRest: (coveredPx: number, level: SheetLevel, sheet: HTMLElement) => void) {
  const sheetRef = useRef<HTMLElement | null>(null);
  /** Everything the low sheet shows; the rest scrolls below it. */
  const headRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLElement | null>(null);
  /** The details below the head: they scroll, and at their top they pull the sheet down. */
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [level, setLevel] = useState<SheetLevel>("low");
  const levelRef = useRef(level);
  const drag = useRef<Drag | null>(null);
  const draggedAt = useRef(Number.NEGATIVE_INFINITY);

  /** How many pixels from the top of the sheet's box a height rests at. */
  const topOf = useCallback((at: SheetLevel): number => {
    const box = sheetRef.current?.offsetHeight ?? 0;
    const shown = headRef.current?.offsetHeight ?? 0;
    if (at === "full") return 0;
    if (at === "mid") return Math.max(0, box - shown - Math.min(330, window.innerHeight * 0.36));
    return Math.max(0, box - shown - (tabsRef.current?.offsetHeight ?? 0));
  }, []);

  const place = useCallback((): void => {
    const element = sheetRef.current;
    if (element === null) return;
    const top = topOf(levelRef.current);
    element.style.setProperty("--og-next-y", `${top}px`);
    onRest(element.offsetHeight - top, levelRef.current, element);
  }, [topOf, onRest]);

  useLayoutEffect(() => {
    levelRef.current = level;
    // Half open, a finger on the details moves the sheet, so they start from their top.
    if (level !== "full" && bodyRef.current !== null) bodyRef.current.scrollTop = 0;
    place();
  }, [level, place]);
  useEffect(() => {
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (drag.current?.live !== true) place(); }) : null;
    if (headRef.current !== null) observer?.observe(headRef.current);
    return () => { window.removeEventListener("resize", place); observer?.disconnect(); };
  }, [place]);

  const begin = useCallback((id: number, x: number, y: number, at: number): void => {
    // At the side of the map it stands still: a swipe there only scrolls.
    if (hasSidePanel()) return;
    drag.current = { id, x, y, from: topOf(levelRef.current), live: false, top: 0, last: y, at, speed: 0 };
  }, [topOf]);
  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
    if (event.button > 0) return;
    begin(event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }, [begin]);

  useEffect(() => {
    const follow = (id: number, x: number, y: number, at: number): void => {
      const now = drag.current;
      const element = sheetRef.current;
      if (now === null || element === null || id !== now.id) return;
      const dy = y - now.y;
      if (!now.live) {
        if (Math.abs(dy) < SLOP_PX || Math.abs(dy) < Math.abs(x - now.x)) return;
        now.live = true;
        element.dataset["dragging"] = "true";
      }
      now.speed = 0.6 * now.speed + (0.4 * (y - now.last)) / Math.max(1, at - now.at);
      now.last = y;
      now.at = at;
      now.top = Math.max(0, Math.min(topOf("low") + 24, now.from + dy));
      element.style.setProperty("--og-next-y", `${now.top}px`);
    };
    const letGo = (): void => { if (drag.current?.id !== TOUCH) end(); };
    const end = (): void => {
      const now = drag.current;
      drag.current = null;
      if (now === null || !now.live) return;
      delete sheetRef.current?.dataset["dragging"];
      if (Math.abs(now.last - now.y) < TAP_PX && Math.abs(now.top - now.from) < TAP_PX) { place(); return; }
      draggedAt.current = performance.now();
      const aim = now.top + now.speed * THROW_MS;
      const next = LEVELS.reduce((best, each) => (Math.abs(topOf(each) - aim) < Math.abs(topOf(best) - aim) ? each : best));
      if (next === levelRef.current) place();
      else setLevel(next);
    };
    const move = (event: globalThis.PointerEvent): void => follow(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    // The details: half open, any swipe on them moves the sheet; full, only a
    // pull down from their top does, and everything else scrolls.
    const body = bodyRef.current;
    const stopPull = body === null ? undefined : listenForPull(body, {
      takes: (target) => (hasSidePanel() ? null : levelRef.current === "mid" ? "any" : levelRef.current === "full" && atTop(target, body) ? "down" : null),
      begin: (x, y, at) => begin(TOUCH, x, y, at),
      follow: (x, y, at) => follow(TOUCH, x, y, at),
      end,
    });
    // Half open, the details run on below the edge of the screen: the Tab key going there opens the rest.
    const reach = (event: FocusEvent): void => {
      if (levelRef.current === "mid" && event.target instanceof HTMLElement && event.target.matches(":focus-visible") && event.target.getBoundingClientRect().bottom > window.innerHeight) setLevel("full");
    };
    body?.addEventListener("focusin", reach);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      body?.removeEventListener("focusin", reach);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
      stopPull?.();
    };
  }, [topOf, place, begin]);

  /** True for the click a browser makes when a drag ends: that is not a tap. */
  const justDragged = useCallback((): boolean => performance.now() - draggedAt.current < 80, []);
  const step = useCallback((): void => setLevel((now) => (now === "low" ? "mid" : now === "mid" ? "full" : "low")), []);
  return { sheetRef, headRef, tabsRef, bodyRef, level, setLevel, step, onPointerDown, justDragged };
}

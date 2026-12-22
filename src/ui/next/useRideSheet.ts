import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

export type SheetLevel = "low" | "mid" | "full";
const LEVELS: readonly SheetLevel[] = ["low", "mid", "full"];
const SLOP_PX = 7;
const THROW_MS = 180;

interface Drag { readonly id: number; readonly x: number; readonly y: number; readonly from: number; live: boolean; top: number; last: number; at: number; speed: number }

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

  useLayoutEffect(() => { levelRef.current = level; place(); }, [level, place]);
  useEffect(() => {
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (drag.current?.live !== true) place(); }) : null;
    if (headRef.current !== null) observer?.observe(headRef.current);
    return () => { window.removeEventListener("resize", place); observer?.disconnect(); };
  }, [place]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
    if (event.button > 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: topOf(levelRef.current), live: false, top: 0, last: event.clientY, at: event.timeStamp, speed: 0 };
  }, [topOf]);

  useEffect(() => {
    const move = (event: globalThis.PointerEvent): void => {
      const now = drag.current;
      const element = sheetRef.current;
      if (now === null || element === null || event.pointerId !== now.id) return;
      const dy = event.clientY - now.y;
      if (!now.live) {
        if (Math.abs(dy) < SLOP_PX || Math.abs(dy) < Math.abs(event.clientX - now.x)) return;
        now.live = true;
        element.dataset["dragging"] = "true";
      }
      now.speed = 0.6 * now.speed + (0.4 * (event.clientY - now.last)) / Math.max(1, event.timeStamp - now.at);
      now.last = event.clientY;
      now.at = event.timeStamp;
      now.top = Math.max(0, Math.min(topOf("low") + 24, now.from + dy));
      element.style.setProperty("--og-next-y", `${now.top}px`);
    };
    const end = (): void => {
      const now = drag.current;
      drag.current = null;
      if (now === null || !now.live) return;
      delete sheetRef.current?.dataset["dragging"];
      draggedAt.current = performance.now();
      const aim = now.top + now.speed * THROW_MS;
      const next = LEVELS.reduce((best, each) => (Math.abs(topOf(each) - aim) < Math.abs(topOf(best) - aim) ? each : best));
      if (next === levelRef.current) place();
      else setLevel(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [topOf, place]);

  /** True for the click a browser makes when a drag ends: that is not a tap. */
  const justDragged = useCallback((): boolean => performance.now() - draggedAt.current < 80, []);
  const step = useCallback((): void => setLevel((now) => (now === "low" ? "mid" : now === "mid" ? "full" : "low")), []);
  return { sheetRef, headRef, tabsRef, level, setLevel, step, onPointerDown, justDragged };
}

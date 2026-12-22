import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

export type SheetLevel = "low" | "mid" | "full";
const LEVELS: readonly SheetLevel[] = ["low", "mid", "full"];
const SLOP_PX = 7;
const THROW_MS = 180;
/** Stands in for a pointer id while a touch on the details moves the sheet. */
const TOUCH = -1;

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

  useLayoutEffect(() => { levelRef.current = level; place(); }, [level, place]);
  useEffect(() => {
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (drag.current?.live !== true) place(); }) : null;
    if (headRef.current !== null) observer?.observe(headRef.current);
    return () => { window.removeEventListener("resize", place); observer?.disconnect(); };
  }, [place]);

  const begin = useCallback((id: number, x: number, y: number, at: number): void => {
    drag.current = { id, x, y, from: topOf(levelRef.current), live: false, top: 0, last: y, at, speed: 0 };
  }, [topOf]);
  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
    if (event.button > 0) return;
    begin(event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }, [begin]);
  /** The details move the sheet too, until it is full: then a finger scrolls them. */
  const onBodyPointerDown = useCallback((event: PointerEvent<HTMLElement>): void => {
    if (levelRef.current === "mid" && event.pointerType !== "mouse") onPointerDown(event);
  }, [onPointerDown]);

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
      draggedAt.current = performance.now();
      const aim = now.top + now.speed * THROW_MS;
      const next = LEVELS.reduce((best, each) => (Math.abs(topOf(each) - aim) < Math.abs(topOf(best) - aim) ? each : best));
      if (next === levelRef.current) place();
      else setLevel(next);
    };
    const move = (event: globalThis.PointerEvent): void => follow(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    // Full sheet: a pull down that starts at the top of the details moves the
    // sheet. The browser owns touch scrolling, so this has to refuse it early.
    const body = bodyRef.current;
    let pull: { readonly x: number; readonly y: number } | null = null;
    const touchStart = (event: TouchEvent): void => {
      const finger = event.touches.length === 1 && levelRef.current === "full" && (body?.scrollTop ?? 0) <= 0 ? event.touches[0] : undefined;
      pull = finger === undefined ? null : { x: finger.clientX, y: finger.clientY };
    };
    const touchMove = (event: TouchEvent): void => {
      const finger = event.touches[0];
      if (pull === null || finger === undefined) return;
      if (drag.current?.id !== TOUCH) {
        const down = finger.clientY - pull.y;
        if (down <= 0 || down < Math.abs(finger.clientX - pull.x)) { pull = null; return; }
        begin(TOUCH, pull.x, pull.y, event.timeStamp);
      }
      if (event.cancelable) event.preventDefault();
      follow(TOUCH, finger.clientX, finger.clientY, event.timeStamp);
    };
    const touchEnd = (): void => { pull = null; if (drag.current?.id === TOUCH) end(); };
    body?.addEventListener("touchstart", touchStart, { passive: true });
    body?.addEventListener("touchmove", touchMove, { passive: false });
    body?.addEventListener("touchend", touchEnd);
    body?.addEventListener("touchcancel", touchEnd);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
      body?.removeEventListener("touchstart", touchStart);
      body?.removeEventListener("touchmove", touchMove);
      body?.removeEventListener("touchend", touchEnd);
      body?.removeEventListener("touchcancel", touchEnd);
    };
  }, [topOf, place, begin]);

  /** True for the click a browser makes when a drag ends: that is not a tap. */
  const justDragged = useCallback((): boolean => performance.now() - draggedAt.current < 80, []);
  const step = useCallback((): void => setLevel((now) => (now === "low" ? "mid" : now === "mid" ? "full" : "low")), []);
  return { sheetRef, headRef, tabsRef, bodyRef, level, setLevel, step, onPointerDown, onBodyPointerDown, justDragged };
}

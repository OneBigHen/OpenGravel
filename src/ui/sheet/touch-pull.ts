/** A finger slips this far on a tap; let go inside it, the tap still counts. */
export const TAP_PX = 12;
/** Stands in for a pointer id while a touch on the details moves the sheet. */
export const TOUCH = -1;

export interface TouchPull {
  /** Which swipes starting here move the sheet; null leaves the finger to the browser. */
  readonly takes: (target: EventTarget | null) => "any" | "down" | null;
  readonly begin: (x: number, y: number, at: number) => void;
  readonly follow: (x: number, y: number, at: number) => void;
  readonly end: () => void;
}

/** True when nothing under the finger is scrolled, or drags by itself (a grip that reorders stops). */
export function atTop(target: EventTarget | null, body: HTMLElement): boolean {
  for (let each = target instanceof Element ? target : null; each !== null && body.contains(each); each = each.parentElement) {
    if (each.scrollTop > 0 || getComputedStyle(each).touchAction === "none") return false;
  }
  return true;
}

/**
 * Lets a finger on a sheet's scrolling details move the sheet itself. The
 * browser owns touch scrolling, so a move has to be refused from its first
 * pixel. An iPhone then drops the tap too, and every real tap slips a pixel,
 * so a finger that never went anywhere is given its tap back.
 */
export function listenForPull(body: HTMLElement, pull: TouchPull): () => void {
  let held: { readonly x: number; readonly y: number; readonly target: EventTarget | null; readonly takes: "any" | "down"; moving: boolean } | null = null;
  const start = (event: TouchEvent): void => {
    const finger = event.touches.length === 1 ? event.touches[0] : undefined;
    const takes = finger === undefined ? null : pull.takes(event.target);
    if (held?.moving === true) pull.end();
    held = finger === undefined || takes === null ? null : { x: finger.clientX, y: finger.clientY, target: event.target, takes, moving: false };
  };
  const move = (event: TouchEvent): void => {
    const finger = event.touches[0];
    if (held === null || finger === undefined) return;
    if (!held.moving) {
      const down = finger.clientY - held.y;
      if (Math.abs(down) < Math.abs(finger.clientX - held.x) || (held.takes === "down" && down <= 0)) { held = null; return; }
      held.moving = true;
      pull.begin(held.x, held.y, event.timeStamp);
    }
    if (event.cancelable) event.preventDefault();
    pull.follow(finger.clientX, finger.clientY, event.timeStamp);
  };
  const end = (event: TouchEvent): void => {
    const was = held;
    held = null;
    if (was === null || !was.moving) return;
    const finger = event.changedTouches[0];
    pull.end();
    const tapped = event.type === "touchend" && finger !== undefined &&
      Math.abs(finger.clientX - was.x) < TAP_PX && Math.abs(finger.clientY - was.y) < TAP_PX;
    if (!tapped || !(was.target instanceof Element)) return;
    if (event.cancelable) event.preventDefault();
    was.target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  body.addEventListener("touchstart", start, { passive: true });
  body.addEventListener("touchmove", move, { passive: false });
  body.addEventListener("touchend", end);
  body.addEventListener("touchcancel", end);
  return () => {
    body.removeEventListener("touchstart", start);
    body.removeEventListener("touchmove", move);
    body.removeEventListener("touchend", end);
    body.removeEventListener("touchcancel", end);
  };
}

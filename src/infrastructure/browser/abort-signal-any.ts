/**
 * `AbortSignal.any` for Safari before 17.4 (iOS 16.4–17.3), which Next.js still
 * supports. Planning, place search and elevation combine a rider's cancel with a
 * time limit through it, so without it every plan on those phones threw a
 * TypeError and the rider saw "No rides came back".
 */
export function abortSignalAny(signals: Iterable<AbortSignal>): AbortSignal {
  const list = [...signals];
  const controller = new AbortController();
  const already = list.find((signal) => signal.aborted);
  if (already !== undefined) {
    controller.abort(already.reason);
    return controller.signal;
  }
  const onAbort = (event: Event): void => {
    for (const signal of list) signal.removeEventListener("abort", onAbort);
    controller.abort((event.target as AbortSignal).reason);
  };
  for (const signal of list) signal.addEventListener("abort", onAbort);
  return controller.signal;
}

/** Installs the fallback only where the browser has none of its own. */
export function installAbortSignalAny(target: { AbortSignal?: typeof AbortSignal } = globalThis): void {
  const ctor = target.AbortSignal;
  if (ctor === undefined || typeof ctor.any === "function") return;
  Object.defineProperty(ctor, "any", { configurable: true, writable: true, value: abortSignalAny });
}

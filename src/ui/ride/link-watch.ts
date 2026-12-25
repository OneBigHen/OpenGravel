/**
 * Whether anything gets through while riding.
 *
 * The phone's word is taken when it says there is no network. When it says there
 * is one, it is asked for a proof now and then: a bar that carries nothing leaves
 * the rider without closures, weather or a new route just the same, and a screen
 * that keeps quiet about it looks like one that has nothing to report.
 */

/** Often enough to be told within a minute, seldom enough to cost nothing next to the map. */
const ASK_EVERY_MS = 30_000;
/** While it is silent, or may be, it is asked sooner. */
const ASK_AGAIN_MS = 5_000;
/** One lost question is a bend in the road; two in a row is no signal. */
const SILENT_TIMES = 2;

export interface LinkWatchDeps {
  /** Resolves when any answer came back at all; rejects when none did in time. */
  readonly ask: () => Promise<unknown>;
  /** The phone itself says it has no network. */
  readonly saysOffline: () => boolean;
  readonly onChange: (noSignal: boolean) => void;
}

/** Starts watching; call the result to stop. */
export function watchLink({ ask, saysOffline, onChange }: LinkWatchDeps): () => void {
  let silent = 0;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const next = (ms: number): void => { clearTimeout(timer); timer = setTimeout(() => void look(), ms); };
  async function look(): Promise<void> {
    const mine = ++turn;
    if (saysOffline()) { silent = SILENT_TIMES; onChange(true); next(ASK_AGAIN_MS); return; }
    // A screen nobody looks at asks nothing. It is asked as soon as it is looked at again.
    if (document.visibilityState === "hidden") return;
    const answered = await ask().then(() => true, () => false);
    if (mine !== turn) return;
    silent = answered ? 0 : silent + 1;
    if (silent === 0 || silent >= SILENT_TIMES) onChange(silent > 0);
    next(silent === 0 ? ASK_EVERY_MS : ASK_AGAIN_MS);
  }
  /** The phone lost its network, which is said at once; or it found one, or is looked at again, which is only a reason to ask. */
  const heard = (): void => { clearTimeout(timer); void look(); };

  window.addEventListener("online", heard);
  window.addEventListener("offline", heard);
  document.addEventListener("visibilitychange", heard);
  onChange(saysOffline());
  next(ASK_AGAIN_MS);
  return () => {
    turn += 1;
    clearTimeout(timer);
    window.removeEventListener("online", heard);
    window.removeEventListener("offline", heard);
    document.removeEventListener("visibilitychange", heard);
  };
}

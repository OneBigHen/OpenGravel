import { describe, expect, it } from "vitest";

import { abortSignalAny, installAbortSignalAny } from "@/infrastructure/browser/abort-signal-any";

describe("AbortSignal.any for older iPhones", () => {
  it("aborts when any one signal aborts, with that signal's reason", () => {
    const rider = new AbortController();
    const ceiling = new AbortController();
    const both = abortSignalAny([rider.signal, ceiling.signal]);
    expect(both.aborted).toBe(false);
    ceiling.abort("too slow");
    expect(both.aborted).toBe(true);
    expect(both.reason).toBe("too slow");
  });

  it("starts aborted when a signal already is", () => {
    const done = new AbortController();
    done.abort("gone");
    const both = abortSignalAny([new AbortController().signal, done.signal]);
    expect(both.aborted).toBe(true);
    expect(both.reason).toBe("gone");
  });

  it("is installed only where the browser has none", () => {
    class OldSignal {}
    const old = { AbortSignal: OldSignal as unknown as typeof AbortSignal };
    installAbortSignalAny(old);
    expect(typeof (old.AbortSignal as unknown as { any?: unknown }).any).toBe("function");
    const own = () => new AbortController().signal;
    class NewSignal { static any = own; }
    const modern = { AbortSignal: NewSignal as unknown as typeof AbortSignal };
    installAbortSignalAny(modern);
    expect((modern.AbortSignal as unknown as { any: unknown }).any).toBe(own);
  });
});

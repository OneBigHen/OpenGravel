import { describe, expect, it, vi } from "vitest";

import { nativeListen } from "@/infrastructure/native/native-listen";

const shell = (plugins: Record<string, unknown>) => ({ Capacitor: { isNativePlatform: () => true, Plugins: plugins } });
const ears = (over: Record<string, unknown> = {}) => ({
  isAvailable: vi.fn(async () => ({ available: true })), listen: vi.fn(async () => ({ text: "find gas" })), stop: vi.fn(async () => undefined), ...over,
});

describe("nativeListen", () => {
  it("is absent in a browser and in an app build without the plugin", () => {
    expect(nativeListen({})).toBeUndefined();
    expect(nativeListen(shell({}))).toBeUndefined();
    expect(nativeListen(shell({ OpenGravelListen: { listen: vi.fn() } }))).toBeUndefined();
  });

  it("passes on what was heard", async () => {
    const plugin = ears();
    const port = nativeListen(shell({ OpenGravelListen: plugin }))!;
    expect(await port.available()).toBe(true);
    expect(await port.listen(["find gas"])).toEqual({ status: "heard", text: "find gas" });
    expect(plugin.listen).toHaveBeenCalledWith({ maxSeconds: 6, phrases: ["find gas"] });
  });

  it("tells a rider who said no to the microphone from one that broke", async () => {
    const failing = (code: string) => nativeListen(shell({ OpenGravelListen: ears({ listen: async () => { throw Object.assign(new Error("x"), { code }); }, isAvailable: async () => { throw new Error("x"); } }) }))!;
    expect(await failing("denied").listen([])).toEqual({ status: "denied" });
    expect(await failing("unavailable").listen([])).toEqual({ status: "failed" });
    expect(await failing("denied").available()).toBe(false);
  });

  it("speaks with the ride's own voice, and a broken voice is only silent", async () => {
    const speak = vi.fn(async () => { throw new Error("no voice"); });
    await nativeListen(shell({ OpenGravelListen: ears(), TextToSpeech: { speak, stop: vi.fn() } }))!.say("Voice on");
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: "Voice on" }));
    await nativeListen(shell({ OpenGravelListen: ears() }))!.say("Voice on");
  });
});

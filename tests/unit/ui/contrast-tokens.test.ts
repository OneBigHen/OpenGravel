/**
 * Contrast contract for the design v3 tokens (DESIGN.md §4): body text 4.5:1,
 * ride numbers 7:1, meaningful graphics 3:1, in Day and in Night. Reads the
 * real tokens.css so the matrix cannot drift from what ships.
 */

import { describe, expect, it } from "vitest";
import { appCss, tokensCss } from "../../helpers/app-css";
import { contrastRatio } from "../../helpers/contrast";

const CSS = tokensCss();

function theme(name: "day" | "night"): Map<string, string> {
  const selector = name === "day" ? /:root,\s*:root\[data-theme="day"\]\s*\{([^}]*)\}/ : /:root\[data-theme="night"\]\s*\{([^}]*)\}/;
  const body = selector.exec(CSS)?.[1] ?? "";
  const values = new Map<string, string>();
  for (const match of body.matchAll(/(--og-[a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)) values.set(match[1] as string, (match[2] as string).toLowerCase());
  return values;
}

const THEMES = { day: theme("day"), night: theme("night") } as const;

describe.each(["day", "night"] as const)("contrast — %s", (name) => {
  const t = THEMES[name];
  const get = (token: string): string => {
    const value = t.get(token);
    expect(value, `${token} must be a hex token in the ${name} block`).toBeDefined();
    return value as string;
  };
  const surfaces = ["--og-bg", "--og-surface", "--og-surface-2"];

  it("text tokens clear 4.5:1 on every surface", () => {
    for (const text of ["--og-ink", "--og-ink-2", "--og-primary-text", "--og-danger", "--og-warn"]) {
      for (const surface of surfaces) {
        expect(contrastRatio(get(text), get(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("ride numbers (ink) clear 7:1 on the surface", () => {
    expect(contrastRatio(get("--og-ink"), get("--og-surface"))).toBeGreaterThanOrEqual(7);
  });

  it("maneuver and primary-action labels clear 7:1", () => {
    expect(contrastRatio(get("--og-on-primary"), get("--og-primary"))).toBeGreaterThanOrEqual(7);
  });

  it("the chosen route and the recording colour read as graphics (3:1)", () => {
    for (const graphic of ["--og-route", "--og-record", "--og-primary"]) {
      expect(contrastRatio(get(graphic), get("--og-surface")), graphic).toBeGreaterThanOrEqual(3);
    }
  });

  it("a selected option's ring reads as a graphic (3:1) on the control track", () => {
    for (const track of ["--og-surface", "--og-surface-2"]) {
      expect(contrastRatio(get("--og-selected-ring"), get(track)), `ring on ${track}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("never uses pure black or pure white for a surface", () => {
    for (const surface of surfaces) expect(["#000000", "#ffffff"]).not.toContain(get(surface));
  });
});

/**
 * The tokens pass above, but a rule can still pair the wrong two. The crash
 * screen's "I'm OK" shipped ink on the primary fill: 1.8:1 by day, 1.7:1 at
 * night (rider sweep, 2026-12-22). Every rule that sets both is checked.
 */
describe("every rule that sets a label on a fill can be read", () => {
  // The emergency card is frozen (docs/PLAN.md §2); its 911 button waits for the owner.
  const FROZEN = [".og-emergency__call"];
  const rules = [...appCss().replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((match) => {
    const selector = (match[1] as string).trim().replace(/\s+/g, " ");
    const body = match[2] as string;
    const color = /(?:^|[;\s])color:\s*var\((--og-[a-z0-9-]+)\)/.exec(body)?.[1];
    const fill = /(?:^|[;\s])background(?:-color)?:\s*var\((--og-[a-z0-9-]+)\)\s*(?:;|$)/.exec(body)?.[1];
    return color === undefined || fill === undefined || FROZEN.includes(selector) ? [] : [{ selector, color, fill }];
  });

  it.each(["day", "night"] as const)("clears 4.5:1 — %s", (name) => {
    const other = name === "day" ? "night" : "day";
    const checked = rules.flatMap(({ selector, color, fill }) => {
      const [text, back] = [THEMES[name].get(color), THEMES[name].get(fill)];
      if (text === undefined || back === undefined || selector.includes(`data-theme="${other}"`)) return [];
      return [{ rule: `${selector} (${color} on ${fill})`, ratio: contrastRatio(text, back) }];
    });
    expect(checked.length).toBeGreaterThan(50);
    expect(checked.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
  });
});

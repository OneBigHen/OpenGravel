/**
 * The iOS status bar (clock, signal, battery) follows the page's theme. The
 * app shell started it as light text for a dark page, so on a Day page the
 * clock was white on cream and could not be read (QA 2026-12-15).
 * Capacitor's names: "DARK" is light text for dark backgrounds, "LIGHT" is
 * dark text for light ones. A no-op in a browser.
 */

interface StatusBarPlugin {
  setStyle(options: { readonly style: "DARK" | "LIGHT" }): Promise<void>;
}

interface Scope {
  readonly Capacitor?: {
    isNativePlatform?(): boolean;
    readonly Plugins?: { readonly StatusBar?: StatusBarPlugin };
  };
  readonly document?: Document;
  readonly MutationObserver?: typeof MutationObserver;
}

/** Keep the status bar readable on the current theme; returns the cleanup. */
export function installStatusBarTheme(scope: Scope = globalThis as unknown as Scope): (() => void) | null {
  const plugin = scope.Capacitor?.isNativePlatform?.() === true ? scope.Capacitor.Plugins?.StatusBar : undefined;
  const root = scope.document?.documentElement;
  if (typeof plugin?.setStyle !== "function" || root === undefined || scope.MutationObserver === undefined) return null;
  let last: string | null = null;
  const apply = (): void => {
    const style = root.dataset.theme === "night" ? "DARK" : "LIGHT";
    if (style === last) return;
    last = style;
    void plugin.setStyle({ style }).catch(() => undefined);
  };
  apply();
  const observer = new scope.MutationObserver(apply);
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

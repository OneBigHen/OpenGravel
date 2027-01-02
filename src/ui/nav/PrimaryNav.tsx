"use client";

import { Fragment, useEffect, useRef } from "react";
import Link from "next/link";

import { Icon } from "@/ui/next/icons";

/**
 * The app's navigation, the same on every page. A real, hidden divider sits
 * between the links: two adjacent inline links once read as one run of text
 * (owner review 2026-09-21).
 */
interface PrimaryNavItem {
  readonly href: string;
  readonly label: string;
}

/** The app's two places. Every surface shows the same nav in the same order. */
const NAV_ITEMS: readonly PrimaryNavItem[] = [
  { href: "/", label: "Ride" },
  { href: "/explore", label: "Library" },
];

export interface PrimaryNavProps {
  /** The href of the surface rendering the nav; that link gets `aria-current`. */
  readonly current?: string;
}

/** Decoration: the link's own label names it. */
export function SettingsIcon() {
  return (
    <svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="og-nav__icon">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}

export function PrimaryNav({ current: page }: PrimaryNavProps) {
  const current = page === "/rides" ? "/explore" : page;
  const shellRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const shell = shellRef.current;
    if (shell === null) return;
    const root = document.documentElement.style;
    const property = "--og-tabbar-measured-h";
    const previous = root.getPropertyValue(property);
    let ownedValue = previous;
    // Publish the rendered bar's height so every page's bottom padding and the
    // planner dock reserve exactly the space it draws — including the extra row
    // a larger text size adds to the labels. This is only a layout measurement.
    const measure = (): void => {
      // The bar floats above the bottom edge, so reserve from its top edge to
      // the bottom of the viewport: the bar plus the gap under it.
      const rect = shell.getBoundingClientRect();
      const height = rect.height > 0 ? Math.max(rect.height, Math.round(window.innerHeight - rect.top)) : 0;
      ownedValue = getComputedStyle(shell).position === "fixed" && height > 0 ? `${height}px` : "";
      if (root.getPropertyValue(property) === ownedValue) return;
      if (ownedValue === "") root.removeProperty(property);
      else root.setProperty(property, ownedValue);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(shell);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      if (root.getPropertyValue(property) !== ownedValue) return;
      if (previous === "") root.removeProperty(property);
      else root.setProperty(property, previous);
    };
  }, []);
  return (
    <div className="og-planner__nav-shell" data-testid="primary-nav" data-places={2} ref={shellRef}>
      <nav className="og-planner__nav" aria-label="Primary">
        {NAV_ITEMS.map((item, index) => (
          <Fragment key={item.href}>
            {index === 0 ? null : (
              <span className="og-nav__sep" aria-hidden="true">
                ·
              </span>
            )}
            <Link href={item.href} prefetch={false} aria-current={item.href === current ? "page" : undefined}>
              <Icon name={item.href === "/" ? "ride" : "library"} />
              <span className="og-nav__label">{item.label}</span>
            </Link>
          </Fragment>
        ))}
      </nav>
      <Link
        className="og-planner__settings-link"
        href="/settings"
        prefetch={false}
        aria-label="Settings"
        aria-current={current === "/settings" ? "page" : undefined}
      >
        <SettingsIcon />
        <span className="og-nav__label og-nav__label--tab-only" aria-hidden="true">Settings</span>
      </Link>
    </div>
  );
}

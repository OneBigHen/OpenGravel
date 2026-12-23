"use client";

/**
 * Settings → More on the map: the side features that stay off the first screen
 * (milestone 3, "one clean front door"). The map opens with search, Loop and
 * Ride; each of these is one switch away, and turning it on puts it back
 * exactly where it was. Hiking and music have their own rows here.
 */

import { setUiLayout, useUiLayout } from "@/ui/stores/ui-layout";
import { setFrontDoorOption, useFrontDoorOption, type FrontDoorOption } from "@/ui/stores/front-door-options";

const ROWS: readonly {
  readonly option: FrontDoorOption;
  readonly label: string;
  readonly meta: string;
  readonly testId: string;
}[] = [
  {
    option: "ask",
    label: "Ask",
    meta: "Describe a ride in your own words. Adds an Ask button to the map and under a planned ride.",
    testId: "settings-ask-toggle",
  },
  {
    option: "cameras",
    label: "Traffic cameras",
    meta: "Adds road cameras to the Layers panel.",
    testId: "settings-cameras-toggle",
  },
];

function FrontDoorRow({ option, ...row }: (typeof ROWS)[number]) {
  return <SwitchRow {...row} on={useFrontDoorOption(option)} onChange={(on) => setFrontDoorOption(option, on)} />;
}

/** The redesign, on unless the rider keeps the look before it on this device. */
function NextLayoutRow() {
  return <SwitchRow label="New look" meta="Off brings back the old planner, Library and ride screen. Your rides stay the same." testId="settings-next-toggle"
    on={useUiLayout() === "next"} onChange={(on) => setUiLayout(on ? "next" : "classic")} />;
}

function SwitchRow({ label, meta, testId, on, onChange }: {
  readonly label: string;
  readonly meta: string;
  readonly testId: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <label className="og-settings__row og-settings__row--switch">
      <span className="og-settings__row-text">
        <span className="og-settings__row-label">{label}</span>
        <span className="og-settings__row-meta">{meta}</span>
      </span>
      {/* The same track-and-knob switch as Avoid highways / Avoid tolls in the planner. */}
      <span className="og-style__switch">
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          data-testid={testId}
          checked={on}
          onChange={(event) => onChange(event.target.checked)}
        />
      </span>
    </label>
  );
}

/**
 * The Ask and traffic-camera rows, rendered as plain siblings inside the
 * closed "More" group so they share its card's hairlines.
 */
export function FrontDoorRows() {
  return <><NextLayoutRow />{ROWS.map((row) => <FrontDoorRow key={row.option} {...row} />)}</>;
}

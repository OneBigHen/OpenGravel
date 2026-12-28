"use client";

/** Menu → Screen: which arrow or bike stands for the rider on the map. */

import Image from "next/image";
import { useSyncExternalStore } from "react";

import { chooseRideMark, readRideMark, RIDE_MARKS, watchRideMark } from "@/application/map/ride-mark";

export function RideMarkPicker() {
  const chosen = useSyncExternalStore(watchRideMark, readRideMark, () => RIDE_MARKS[0]!);
  return (
    <div className="og-ride-marks" role="radiogroup" aria-label="You on the map" data-testid="ride-mark-picker">
      <p className="og-ride__switch-row-label" aria-hidden="true">You on the map</p>
      <div className="og-ride-marks__row">
        {RIDE_MARKS.map((mark) => (
          <button
            key={mark.id}
            type="button"
            role="radio"
            aria-checked={mark.id === chosen.id}
            className="og-ride-marks__mark"
            data-testid={`ride-mark-${mark.id}`}
            onClick={(): void => chooseRideMark(mark.id)}
          >
            {mark.image === null
              ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 20 20.7 12 16.7 4 20.7Z" /></svg>
              : <Image src={mark.image} alt="" width={56} height={56} unoptimized />}
            <span>{mark.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

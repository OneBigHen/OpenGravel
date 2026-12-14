import { Fragment } from "react";

export interface RideLineFact {
  readonly text: string;
  readonly note?: string;
  readonly className?: string;
  readonly testId?: string;
}

/** A single scan line across planning, discovery and the ride library.
 * The caller supplies evidence: this component never estimates missing facts.
 */
export function RideFactLine({ facts, className, testId, id }: {
  readonly facts: readonly RideLineFact[];
  readonly className: string;
  readonly testId?: string;
  readonly id?: string;
}) {
  if (facts.length === 0) return null;
  return (
    <span className={`${className} og-ride-fact-line`} data-testid={testId} id={id}>
      {facts.map((fact, index) => (
        <Fragment key={`${index}-${fact.text}`}>
          {index === 0 ? null : <span className="og-ride-fact-line__separator" aria-hidden="true">{"\u00a0· "}</span>}
          <span className={fact.className} data-testid={fact.testId} title={fact.note}>{fact.text}</span>
        </Fragment>
      ))}
    </span>
  );
}

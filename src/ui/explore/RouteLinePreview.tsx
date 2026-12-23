import { PREVIEW_HEIGHT, PREVIEW_WIDTH, linePreviewPoints } from "@/ui/explore/line-preview";
import type { Coordinate } from "@/domain/ride/types";

/** A row's thumbnail: drawn at about half this, so the start dot reads at 64px. */
const SQUARE = 160;

/**
 * A ride's own line in a 16:9 frame, for a device that has no basemap image.
 * It is the picture of the ride, so it is what the card or page leads with.
 */
export function RouteLinePreview({
  line,
  name,
  className,
  square = false,
}: {
  readonly line: readonly Coordinate[];
  readonly name: string;
  readonly className?: string;
  /** Fitted to a square thumbnail, so a tall ride fills it instead of floating in a letterbox. */
  readonly square?: boolean;
}) {
  const [width, height] = square ? [SQUARE, SQUARE] : [PREVIEW_WIDTH, PREVIEW_HEIGHT];
  const points = linePreviewPoints(line, width, height);
  if (points === "") return null;
  const [x, y] = points.split(" ", 1)[0]!.split(",");
  return (
    <div
      className={className === undefined ? "og-line-preview" : `og-line-preview ${className}`}
      role="img"
      aria-label={`${name} route shape`}
      data-testid="route-line-preview"
    >
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={x} cy={y} r="8" fill="var(--og-surface)" stroke="currentColor" strokeWidth="4" />
      </svg>
    </div>
  );
}

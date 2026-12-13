import type { RideCard } from "@/application/ride-metrics/ride-card";
import { distanceStat, durationStat, type RideStatText } from "@/application/ride-metrics/ride-summary";
import { projectTrackPoints, toPolylinePoints } from "@/ui/rides/track-projection";

const BOX = { width: 360, height: 180, padding: 18 };
// Two contour fans and a small scrambler. Paths are shared with the exported picture.
const contours = Array.from({ length: 14 }, (_, index) => {
  const x = index * 12;
  return `M${90 + x} -5 C${40 + x} 70 ${-50 + x} 10 ${-90 + x} 190 M${450 - x} -5 C${440 - x} 115 ${305 - x} 90 ${270 - x} 185`;
});
const bike = "M2 27a10 10 0 1 0 20 0 10 10 0 1 0-20 0M6 27a6 6 0 1 0 12 0 6 6 0 1 0-12 0M42 27a10 10 0 1 0 20 0 10 10 0 1 0-20 0M46 27a6 6 0 1 0 12 0 6 6 0 1 0-12 0M2 9l20 3q9-9 19-2l-3-6h-6V1h9l4 7h5v5h-3l7 15h-4l-8-14-4 13-6 4H22l-12-2 1-4 11-2-6-7-12-3Z";

function posterLine(card: RideCard) {
  // The thumbnail projection fills its box. Fit the box to the actual track first.
  const lats = card.line.map(p => p.lat);
  const lons = card.line.map(p => p.lon);
  const w = (Math.max(...lons) - Math.min(...lons)) * Math.cos((lats[0] ?? 0) * Math.PI / 180);
  const h = Math.max(...lats) - Math.min(...lats);
  const scale = Math.min(324 / w, 144 / h);
  if (!Number.isFinite(scale)) return [];
  const size = { width: w * scale, height: h * scale, padding: 0 };
  return projectTrackPoints(card.line, card.line, size).map(({ x, y }) => ({
    x: x + (BOX.width - size.width) / 2, y: y + (BOX.height - size.height) / 2,
  }));
}

function facts(card: RideCard) {
  const { dirtShare, unknownMeters } = card.surface;
  const partial = unknownMeters > 1 && dirtShare !== null;
  const dirt = dirtShare === null ? null : { value: String(Math.round(100 * dirtShare)), unit: "%" };
  const stats: { id: string; label: string; stat: RideStatText | null }[] = [
    { id: "miles", label: "Distance", stat: card.numbers.distance },
    { id: "moving", label: "Moving time", stat: card.numbers.moving },
    { id: "average", label: "Moving avg", stat: card.average },
    { id: "climb", label: "Climb", stat: card.numbers.climb },
    { id: "dirt", label: partial ? "Dirt/gravel*" : "Dirt/gravel", stat: dirt },
  ];
  const elapsed = card.startedAt && card.endedAt ? Date.parse(card.endedAt) - Date.parse(card.startedAt) : (card.elapsedSeconds ?? 0) * 1000;
  const total = elapsed >= 60000 ? durationStat(elapsed) : null;
  const date = [card.date, card.startedAt ? new Date(card.startedAt).getFullYear() : null,
    total ? `${total.value} ${total.unit} total` : null].filter(Boolean).join(" · ");
  const road = card.road && distanceStat(card.road.riddenMeters, card.units);
  const unknown = distanceStat(unknownMeters, card.units);
  const note = partial ? `*Of measured surface · ${unknown.value} ${unknown.unit} unknown` : null;
  return { stats, date, note, road: road ? `${card.road?.name} · ${road.value} ${road.unit}` : null };
}

export function RecapPoster({ card }: { card: RideCard }) {
  const { stats, date, note, road } = facts(card);
  const points = posterLine(card);
  const start = points[0];
  return <div className="og-ride-card__plate" data-testid="recap-poster">
    <header>
      <p data-testid="ride-card-date">{date}</p>
      <h3 data-testid="ride-card-title">{card.title}</h3>
    </header>
    {!start ? <p data-testid="ride-card-no-line">No line was recorded for this ride.</p> :
      <svg viewBox="0 0 360 180" role="img" aria-label={`The line of ${card.title}, ${date}.`} data-testid="ride-card-line">
        <g fill="none" stroke="var(--og-line)">{contours.map(d => <path key={d} d={d} />)}</g>
        <polyline className="og-ride-card__line" points={toPolylinePoints(points)} />
        <circle cx={start.x} cy={start.y} r="6" fill="var(--og-surface)" stroke="var(--og-ink)" strokeWidth="3" />
      </svg>}
    <dl>
      {stats.map(({ id, label, stat }) => <div key={id} data-testid={`ride-card-${id}`} data-unknown={stat === null || undefined}>
        <dt>{label}</dt>
        <dd><span className="og-ride-card__number">{stat?.value ?? "—"}</span> {stat?.unit ?? <span className="og-visually-hidden">not measured</span>}</dd>
      </div>)}
    </dl>
    {note && <p data-testid="ride-card-surface-note">{note}</p>}
    {road && <p className="og-recap-road" data-testid="recap-road">
      <span className="og-visually-hidden">Best curves on </span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--og-route)" strokeWidth="2" aria-hidden="true">
        <path d="M3 20h13a4 4 0 0 0 0-8H8a4 4 0 0 1 0-8h12m-4-3 4 3-4 3" />
      </svg>{road}</p>}
    <footer><svg width="52" height="32" viewBox="0 0 64 39" aria-hidden="true"><path d={bike} fillRule="evenodd" fill="currentColor" /></svg>OpenGravel</footer>
  </div>;
}

/** Draw directly from local data and the active theme. No image requests or canvas taint. */
export async function renderCardPng(card: RideCard): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const style = getComputedStyle(document.body);
  const token = (name: string) => style.getPropertyValue("--og-" + name).trim();
  const ink = token("ink");
  const secondary = token("ink-2");
  const surface = token("surface");
  const { date, stats, note, road } = facts(card);
  const points = posterLine(card);
  ctx.scale(3, 3);
  ctx.fillStyle = surface;
  ctx.fillRect(0, 0, 360, 450);
  const print = (value: string, x: number, y: number, size: number, width: number, color = ink) => {
    ctx.fillStyle = color;
    ctx.font = `700 ${size}px ${token("face-display") || "sans-serif"}`;
    ctx.fillText(value, x, y, width);
  };
  print(date.toUpperCase(), 20, 29, 13, 320, secondary);
  print(card.title, 20, 61, 31, 320);
  ctx.save();
  ctx.translate(0, 76);
  ctx.beginPath();
  ctx.rect(0, 0, BOX.width, BOX.height);
  ctx.clip();
  ctx.fillStyle = token("surface-2");
  ctx.fillRect(0, 0, BOX.width, BOX.height);
  ctx.strokeStyle = token("line");
  if (typeof Path2D !== "undefined") for (const d of contours) ctx.stroke(new Path2D(d));
  const start = points[0];
  if (start) {
    ctx.lineWidth = 5;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = token("route");
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (const point of points) ctx.lineTo(point.x, point.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(start.x, start.y, 6, 0, 2 * Math.PI);
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = ink;
    ctx.stroke();
  } else print("No line recorded", 20, 90, 14, 320, secondary);
  ctx.restore();
  stats.forEach(({ label, stat }, index) => {
    const main = index < 2;
    const x = 20 + (main ? 166 * index : 110 * (index - 2));
    const y = main ? 278 : 338;
    const width = main ? 150 : 100;
    print(label.toUpperCase(), x, y, 11, width, secondary);
    const size = main ? 36 : 23;
    const value = stat?.value ?? "—";
    print(value, x, y + size, size, width - 29);
    if (stat) {
      const measure = ctx.measureText(value)?.width ?? 0;
      print(stat.unit, x + Math.min(width - 29, measure) + 4, y + size, 13, 25, secondary);
    }
  });
  if (note) print(note, 20, 380, 12, 320, secondary);
  if (road) print(`Best curves · ${road}`, 20, 399, 14, 320);
  ctx.fillStyle = token("line");
  ctx.fillRect(20, 410, 320, 1);
  print("OpenGravel", 228, 437, 20, 112);
  ctx.translate(20, 416);
  ctx.scale(0.75, 0.75);
  if (typeof Path2D !== "undefined") ctx.fill(new Path2D(bike), "evenodd");
  return new Promise(resolve => canvas.toBlob(resolve, "image/png"));
}

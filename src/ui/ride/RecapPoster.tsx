import { useEffect, useState } from "react";

import { staticAreaMap } from "@/application/map/static-map";
import type { RideCard } from "@/application/ride-metrics/ride-card";
import { distanceStat, durationStat, type RideStatText } from "@/application/ride-metrics/ride-summary";
import type { Coordinate } from "@/domain/ride/types";
import { toPolylinePoints } from "@/ui/rides/track-projection";

/** The map's own size: half the shared picture's, so its 2x image lands there pixel for pixel. */
const BOX = { width: 540, height: 270, padding: 30 };
const CREDIT = "© Mapbox © OpenStreetMap";
const MAP_TIMEOUT_MS = 8_000;
const bike = "M2 27a10 10 0 1 0 20 0 10 10 0 1 0-20 0M6 27a6 6 0 1 0 12 0 6 6 0 1 0-12 0M42 27a10 10 0 1 0 20 0 10 10 0 1 0-20 0M46 27a6 6 0 1 0 12 0 6 6 0 1 0-12 0M2 9l20 3q9-9 19-2l-3-6h-6V1h9l4 7h5v5h-3l7 15h-4l-8-14-4 13-6 4H22l-12-2 1-4 11-2-6-7-12-3Z";

function facts(card: RideCard) {
  const { dirtShare, unknownMeters } = card.surface;
  // Under a tenth of a mile reads "0.0 mi unknown", which says nothing.
  const partial = unknownMeters > 80 && dirtShare !== null;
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

export interface RecapMap {
  readonly token: string | undefined;
  readonly night: boolean;
}

const projected = (frame: readonly Coordinate[], { token, night }: RecapMap) => staticAreaMap(frame, { token, night, ...BOX });

function drawnLine(card: RideCard, map: RecapMap) {
  const area = projected(card.line, map);
  return area === null ? [] : card.line.map(area.project);
}

/**
 * The map under a line, fetched once for the card and its picture. It is
 * `null` until it is in, and stays so with no signal: the line then stands on
 * plain paper, never on scenery that is not there.
 */
export function useRecapMap(frame: readonly Coordinate[] | null, map: RecapMap): HTMLImageElement | null {
  const url = frame === null ? null : projected(frame, map)?.url ?? null;
  const [loaded, setLoaded] = useState<{ readonly url: string; readonly image: HTMLImageElement } | null>(null);
  useEffect(() => {
    if (url === null) return;
    const ended = new AbortController();
    let objectUrl: string | null = null;
    void (async () => {
      try {
        // Its own copy: an image straight from Mapbox would lock the canvas.
        const answer = await fetch(url, { signal: AbortSignal.any([ended.signal, AbortSignal.timeout(MAP_TIMEOUT_MS)]) });
        if (!answer.ok) return;
        objectUrl = URL.createObjectURL(await answer.blob());
        const image = new Image();
        image.src = objectUrl;
        await image.decode();
        if (!ended.signal.aborted) setLoaded({ url, image });
      } catch {
        // No map: the line is drawn on its own.
      }
    })();
    return () => { ended.abort(); if (objectUrl !== null) URL.revokeObjectURL(objectUrl); };
  }, [url]);
  return loaded !== null && loaded.url === url ? loaded.image : null;
}

/** A ride's line on its map, with the stretch worth keeping marked on it: held, or only pointed out. */
export function RideLineMap({ line, frame = line, best = null, held = false, map, image, label }: {
  readonly line: readonly Coordinate[]; readonly frame?: readonly Coordinate[]; readonly best?: readonly Coordinate[] | null; readonly held?: boolean;
  readonly map: RecapMap; readonly image: HTMLImageElement | null; readonly label: string;
}) {
  const area = projected(frame, map);
  if (area === null || line.length === 0) return <p data-testid="ride-card-no-line">No line was recorded for this ride.</p>;
  const points = line.map(area.project);
  const stretch = best === null ? [] : best.map(area.project);
  const start = points[0]!;
  const ends = stretch.length < 2 ? [] : [stretch[0]!, stretch.at(-1)!];
  return (
    <svg viewBox={`0 0 ${BOX.width} ${BOX.height}`} role="img" aria-label={label} data-testid="ride-card-line" data-map={image !== null}>
      {image && <image href={image.src} width={BOX.width} height={BOX.height} />}
      <polyline className="og-ride-card__line og-ride-card__line--casing" points={toPolylinePoints(points)} />
      <polyline className="og-ride-card__line" points={toPolylinePoints(points)} />
      {ends.length === 0 ? null : <g className="og-ride-card__best" data-held={held} data-testid="ride-card-best">
        <polyline className="og-ride-card__line og-ride-card__line--casing" points={toPolylinePoints(stretch)} />
        <polyline className="og-ride-card__line" points={toPolylinePoints(stretch)} />
        {ends.map(({ x, y }, index) => <circle key={index} cx={x} cy={y} r="9" />)}
      </g>}
      {held ? null : <circle cx={start.x} cy={start.y} r="8" fill="var(--og-surface)" stroke="var(--og-ink)" strokeWidth="4" />}
      {image && <text className="og-ride-card__credit" x={BOX.width - 8} y={BOX.height - 9} textAnchor="end">{CREDIT}</text>}
    </svg>
  );
}

export function RecapPoster({ card, map, image, best = null }: { card: RideCard; map: RecapMap; image: HTMLImageElement | null; readonly best?: readonly Coordinate[] | null }) {
  const { stats, date, note, road } = facts(card);
  return <div className="og-ride-card__plate" data-testid="recap-poster">
    <header>
      <p data-testid="ride-card-date">{date}</p>
      <h3 data-testid="ride-card-title">{card.title}</h3>
    </header>
    <RideLineMap line={card.line} best={best} map={map} image={image} label={`The line of ${card.title}, ${date}.`} />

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

/** Draw from local data, the active theme and the map already on the card. It asks for nothing itself. */
export async function renderCardPng(card: RideCard, map: RecapMap, image: HTMLImageElement | null): Promise<Blob | null> {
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
  const points = drawnLine(card, map);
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
  ctx.rect(0, 0, 360, 180);
  ctx.clip();
  ctx.fillStyle = token("surface-2");
  ctx.fillRect(0, 0, 360, 180);
  const start = points[0];
  if (start) {
    ctx.save();
    ctx.scale(360 / BOX.width, 180 / BOX.height);
    if (image) ctx.drawImage(image, 0, 0, BOX.width, BOX.height);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (const point of points) ctx.lineTo(point.x, point.y);
    ctx.lineWidth = 11;
    ctx.strokeStyle = surface;
    ctx.stroke();
    ctx.lineWidth = 6;
    ctx.strokeStyle = token("route");
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(start.x, start.y, 8, 0, 2 * Math.PI);
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = ink;
    ctx.stroke();
    if (image) {
      ctx.font = `600 13px ${token("face-display") || "sans-serif"}`;
      ctx.textAlign = "right";
      ctx.strokeStyle = surface;
      ctx.strokeText(CREDIT, BOX.width - 8, BOX.height - 9);
      ctx.fillStyle = ink;
      ctx.fillText(CREDIT, BOX.width - 8, BOX.height - 9);
    }
    ctx.restore();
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

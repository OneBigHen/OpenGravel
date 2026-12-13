import { useEffect, useState } from "react";
import { alongRideStopRows, alongRideMileLabel } from "@/application/explore/along-ride-stops";
import { usePlannerDaylight } from "./hooks/usePlannerDaylight";
import { surpriseReturn, type surpriseHero, type surprisePlan } from "@/application/planner/surprise";
import type { MapLayersSource } from "@/application/map-layers";
import type { Coordinate } from "@/domain/ride/types";
import type { SurpriseAction } from "./IntentComposer";

export interface SurpriseResult extends SurpriseAction {
  readonly plan: ReturnType<typeof surprisePlan>;
  readonly source: MapLayersSource | undefined;
}

function Icon({ path }: { path: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

export function SurpriseHighlights({ geometry, hero, source }: {
  geometry: readonly Coordinate[];
  hero: ReturnType<typeof surpriseHero>;
  source: MapLayersSource | undefined;
}) {
  const { departureAt } = usePlannerDaylight({ departure: { kind: "now" }, time: { kind: "none" }, durationSeconds: hero.seconds });
  const back = departureAt ? surpriseReturn(hero.plan, hero.seconds, Date.parse(departureAt)) : hero.back;
  const [photo, setPhoto] = useState<{ geometry: readonly Coordinate[]; text: string } | null>(null);
  useEffect(() => {
    if (!source?.along || geometry.length < 2) return;
    const controller = new AbortController();
    void source.along(geometry.map(({ lon, lat }) => [lon, lat]), "viewpoints", controller.signal).then(answer => {
      if (!answer.available || controller.signal.aborted) return;
      const nearest = alongRideStopRows(answer.stops).filter(stop => stop.layer === "viewpoints")
        .sort((a, b) => a.offMeters - b.offMeters)[0];
      if (nearest) setPhoto({ geometry, text: `${nearest.name} · ${alongRideMileLabel(nearest.mile)}` });
    }).catch(() => { /* A viewpoint is optional. */ });
    return () => controller.abort();
  }, [geometry, source]);
  return <div className="og-surprise" data-testid="surprise-hero">
    {hero.note && <strong role="status">{hero.note}</strong>}
    <p data-testid="surprise-return"><Icon path="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 3v4M3 8l2 2m16-2-2 2" />{back}</p>
    {hero.curve && <p data-testid="surprise-curve"><Icon path="M4 20h12a4 4 0 0 0 0-8H8a4 4 0 0 1 0-8h11m-3-3 3 3-3 3" />{hero.curve}</p>}
    {photo?.geometry === geometry && <p data-testid="surprise-photo"><Icon path="M3 7h4l2-3h6l2 3h4v13H3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0" />{photo.text}</p>}
  </div>;
}

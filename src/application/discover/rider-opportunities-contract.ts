import type { RiderOpportunity } from "./rider-opportunities";

export interface RiderOpportunitiesBody {
  readonly generatedAt: string;
  readonly mode: "near" | "route";
  readonly opportunities: readonly RiderOpportunity[];
  readonly searchedRadiusMiles: number | null;
  readonly sources: readonly {
    readonly id: string;
    readonly status: "ok" | "unavailable" | "partial";
    readonly reason: string | null;
  }[];
  /** A slow source is still filling in; ask once more shortly. */
  readonly pending?: boolean;
  /** Set when the events shown are a saved copy from this instant. */
  readonly savedAt?: string;
}

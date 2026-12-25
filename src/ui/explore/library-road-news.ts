"use client";

import { useSyncExternalStore } from "react";

import { ROAD_NEWS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { stoppingNotices, stopsInShort, type LineCheck } from "@/application/route-intelligence/line-check";

/**
 * What stopped a ride the last time its roads were checked, for its row in the
 * Library: said with its age, and only when there is something to say. A row
 * without it was not checked, or was checked and had nothing: it never says
 * the road is open. The ride's page and Start ask again.
 */
const REMEMBERED = 40;
/** Older than a day is not news about today's roads. */
const MAX_AGE_MS = 24 * 3_600_000;

interface RoadNews { readonly id: string; readonly at: number; readonly says: string }

/** What is stored, read again only when it changed: cleared data is gone from the rows at once. */
let last: { readonly raw: string | null; readonly news: readonly RoadNews[] } = { raw: null, news: [] };
const listeners = new Set<() => void>();

const isNews = (value: unknown): value is RoadNews => {
  const { id, at, says } = (value ?? {}) as Partial<RoadNews>;
  return typeof id === "string" && typeof at === "number" && Number.isFinite(at) && typeof says === "string";
};

function read(): readonly RoadNews[] {
  let raw: string | null = null;
  try { raw = globalThis.localStorage?.getItem(ROAD_NEWS_STORAGE_KEY) ?? null; } catch { /* Nothing kept. */ }
  if (raw === last.raw) return last.news;
  let stored: unknown = [];
  try { stored = JSON.parse(raw ?? "[]"); } catch { /* Not ours. */ }
  last = { raw, news: Array.isArray(stored) ? stored.filter(isNews) : [] };
  return last.news;
}

/** Both the closures and the access rules were read for this ride, and what was read still holds. */
const complete = ({ closures, access }: LineCheck): boolean => [closures, access].every(({ status }) => status === "known" || status === "estimated");

/** What the roads under a ride answered, and when. A whole answer with nothing in the way takes the old news back; half an answer, or a stale one, leaves it. */
export function rememberRoadNews(id: string, check: LineCheck, at: number): void {
  const stopping = stoppingNotices(check);
  if (stopping.length === 0 && !complete(check)) return;
  const others = read().filter((each) => each.id !== id && at - each.at < MAX_AGE_MS);
  if (stopping.length === 0 && others.length === read().length) return;
  const news = stopping.length === 0 ? others : [...others, { id, at, says: (stopsInShort(stopping) ?? "Road closed or restricted").replace(/\.$/, "") }].slice(-REMEMBERED);
  try { globalThis.localStorage?.setItem(ROAD_NEWS_STORAGE_KEY, JSON.stringify(news)); } catch { return; }
  for (const listener of listeners) listener();
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 2 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

/** "Closed at mile 12 · checked 2 h ago", or `null`. */
export function roadNewsWords(id: string, now = Date.now()): string | null {
  const found = read().find((each) => each.id === id);
  const age = found === undefined ? Infinity : now - found.at;
  return found === undefined || age < 0 || age >= MAX_AGE_MS ? null : `${found.says} · checked ${ago(age)}`;
}

/** The age moves on while the list is open. */
const TICK_MS = 60_000;
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const timer = setInterval(listener, TICK_MS);
  return () => { listeners.delete(listener); clearInterval(timer); };
}

export function useLibraryRoadNews(id: string): string | null {
  return useSyncExternalStore(subscribe, () => roadNewsWords(id), () => null);
}

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LineCheck, LineNotice } from "@/application/route-intelligence/line-check";
import { ROAD_NEWS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { rememberRoadNews, roadNewsWords, useLibraryRoadNews } from "@/ui/explore/library-road-news";

const read = (status: LineCheck["closures"]["status"]): LineCheck["closures"] => ({ value: 0, status, confidence: null, provenance: [] });
const check = (notices: readonly LineNotice[], closures: LineCheck["closures"]["status"] = "known"): LineCheck => ({ closures: read(closures), access: read("known"), notices });
const closed: LineNotice = { code: "road-closed", message: "Gun Club Road closed", mile: 12.4 };
const NOON = Date.parse("2026-12-24T17:00:00Z");
const HOUR = 3_600_000;

beforeEach(() => { localStorage.clear(); });
afterEach(cleanup);

describe("what stopped a ride, in its row", () => {
  it("says the closure with the age of the answer, and nothing about a ride nobody checked", () => {
    rememberRoadNews("a", check([closed]), NOON);
    expect(roadNewsWords("a", NOON + 60_000)).toBe("Closed at mile 12 · checked just now");
    expect(roadNewsWords("a", NOON + 2.5 * HOUR)).toBe("Closed at mile 12 · checked 2 h ago");
    expect(roadNewsWords("b", NOON)).toBeNull();
  });

  it("is not news after a day, and a clock set back does not make it new", () => {
    rememberRoadNews("a", check([closed]), NOON);
    expect(roadNewsWords("a", NOON + 24 * HOUR)).toBeNull();
    expect(roadNewsWords("a", NOON - 1)).toBeNull();
  });

  it("takes the news back only when every source answered", () => {
    rememberRoadNews("a", check([closed]), NOON);
    rememberRoadNews("a", check([], "unavailable"), NOON + HOUR);
    rememberRoadNews("a", check([], "unknown"), NOON + HOUR);
    rememberRoadNews("a", check([], "stale"), NOON + HOUR);
    expect(roadNewsWords("a", NOON + HOUR)).toBe("Closed at mile 12 · checked 1 h ago");
    rememberRoadNews("a", check([]), NOON + HOUR);
    expect(roadNewsWords("a", NOON + HOUR)).toBeNull();
  });

  it("never says a clean road is open", () => {
    rememberRoadNews("a", check([{ code: "road-work-on-route", message: "Road work", mile: 3 }]), NOON);
    expect(roadNewsWords("a", NOON)).toBeNull();
  });

  it("is gone with the rider's data, and survives storage that is not ours", () => {
    rememberRoadNews("a", check([closed]), NOON);
    expect(roadNewsWords("a", NOON)).toContain("Closed at mile 12");
    localStorage.clear();
    expect(roadNewsWords("a", NOON)).toBeNull();
    rememberRoadNews("b", check([closed]), NOON);
    expect(roadNewsWords("a", NOON)).toBeNull();
    localStorage.setItem(ROAD_NEWS_STORAGE_KEY, "[{\"id\":4},null");
    expect(roadNewsWords("a", NOON)).toBeNull();
    localStorage.setItem(ROAD_NEWS_STORAGE_KEY, "[{\"id\":4},null]");
    expect(roadNewsWords("a", NOON)).toBeNull();
  });

  it("ages while the list is open", () => {
    vi.useFakeTimers({ now: NOON });
    try {
      const Row = () => <p>{useLibraryRoadNews("a") ?? "nothing said"}</p>;
      rememberRoadNews("a", check([closed]), NOON);
      render(<Row />);
      act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(screen.getByText("Closed at mile 12 · checked 5 min ago")).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(24 * HOUR));
      expect(screen.getByText("nothing said")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("reaches a row that is already on the screen", () => {
    const Row = () => <p>{useLibraryRoadNews("a") ?? "nothing said"}</p>;
    render(<Row />);
    expect(screen.getByText("nothing said")).toBeInTheDocument();
    act(() => rememberRoadNews("a", check([closed]), Date.now()));
    expect(screen.getByText("Closed at mile 12 · checked just now")).toBeInTheDocument();
  });
});

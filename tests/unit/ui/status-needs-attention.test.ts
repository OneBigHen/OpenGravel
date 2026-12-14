import { describe, expect, it } from "vitest";
import { statusNeedsAttention, type PlannerWorkspaceStatusProps } from "@/ui/planner/PlannerWorkspaceStatus";

// The map-first phone home hides its idle sheet; a failure must keep it (review of #397).
const quiet = {
  statusMessage: "",
  saveStatus: { state: "saved", result: null },
  updateHighlight: null,
  updateRecovery: null,
  recoveryActions: null,
  conflict: null,
  conflicts: [],
  errorMessage: null,
  renderError: null,
  mapLoadStatus: { state: "ready", reason: null },
} as unknown as PlannerWorkspaceStatusProps;

describe("statusNeedsAttention", () => {
  it("is false for a quiet idle head", () => {
    expect(statusNeedsAttention(quiet)).toBe(false);
  });

  it.each([
    ["a failed map", { mapLoadStatus: { state: "failed", reason: "style" } }],
    ["a full storage quota", { saveStatus: { state: "quota", result: null } }],
    ["a newer copy in another tab", { conflict: { kind: "newer" } }],
    ["a planner error", { errorMessage: "No route found." }],
  ])("is true with %s", (_name, patch) => {
    expect(statusNeedsAttention({ ...quiet, ...patch } as unknown as PlannerWorkspaceStatusProps)).toBe(true);
  });

  it("ignores one layer that could not be drawn", () => {
    expect(statusNeedsAttention({ ...quiet, renderError: { kind: "source", detail: "roads" } } as unknown as PlannerWorkspaceStatusProps)).toBe(false);
  });

  it("ignores a still-loading map", () => {
    expect(statusNeedsAttention({ ...quiet, mapLoadStatus: { state: "loading", reason: null } })).toBe(false);
  });
});

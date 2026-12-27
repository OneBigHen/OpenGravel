import { expect, test } from "@playwright/test";

const ROUTE_ID = "sample-ridge-loop";
const ROUTE_NAME = "Sample Ridge Loop";

test("filters the catalog, opens a route, uses its community forms, exports GPX, and rides it", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  // A route the rider already read must not be planned again to be ridden.
  // The ride below asks Spotify for its state; this gate's origin is not a
  // registered Spotify app, so answer as a rider who has not connected it.
  await page.route("**/api/spotify/state", (route) => route.fulfill({ json: {
    connection: "disconnected", accountConnected: false, isPlaying: false, track: null, errorMessage: null,
  } }));
  // This gate has no router. Answer as one that knows no turns on this line, and
  // count: a ride that got its answer is never asked about twice.
  let lineQuestions = 0;
  await page.route("**/api/line-turns", (route) => {
    lineQuestions += 1;
    return route.fulfill({ json: { instructions: null, evidence: null } });
  });
  const planRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/route-plan")) planRequests.push(request.url());
  });

  await page.goto("/explore");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(page.locator(".og-explore-card")).toHaveCount(3);
  await page.getByRole("searchbox", { name: "Search routes" }).fill("sample ridge loop");
  const routeLink = page.getByRole("link", { name: new RegExp(ROUTE_NAME) });
  await expect(routeLink).toBeVisible();
  await expect(page.locator(".og-explore-card")).toHaveCount(1);
  await routeLink.click();
  await expect(page).toHaveURL(new RegExp(`/explore/${ROUTE_ID}$`));
  await expect(page.getByRole("heading", { name: ROUTE_NAME })).toBeVisible();
  // The route's other versions, in the words a rider uses for them.
  await expect(page.getByRole("region", { name: "Other versions of this ride" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Other versions of this ride" })).toContainText("2 versions");
  // With no road matched to our data there is no road-by-road surface, so the
  // section is absent rather than heading an explanation of its own absence.
  await expect(page.getByRole("heading", { name: "Roads on this ride" })).toHaveCount(0);
  // No surface or curvature evidence: the facts line states what is known and
  // says nothing about either, rather than printing an absence.
  await expect(page.getByTestId("ride-page-numbers")).toContainText("17 mi");
  await expect(page.getByTestId("ride-page-numbers")).toContainText("58 min");
  await expect(page.getByRole("heading", { name: "Route notes" })).toBeVisible();
  // The rating count is stated once ("No ratings yet", never "No ratings yet · 0 ratings").
  await expect(page.locator(".og-route-community__meta")).toBeVisible();
  await expect(page.getByText(/·\s*0 ratings/)).toHaveCount(0);
  // Posting needs no account and no location, and the screen no longer explains that.
  await expect(page.getByText(/Posted from this device/)).toHaveCount(0);
  await expect(page.getByText(/do not request your GPS location/)).toHaveCount(0);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export GPX" }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/\.gpx$/i);

  await page.getByRole("radio", { name: "4 stars" }).click();
  await expect(page.getByText("Thanks. Your rating is saved.")).toBeVisible();
  await expect(page.getByRole("radio", { name: "4 stars" })).toBeChecked();
  await page.locator("summary", { hasText: "Leave a comment" }).click();
  await page.getByRole("textbox", { name: "Leave a comment" }).fill("This synthetic sample opened correctly.");
  await page.getByRole("button", { name: "Post comment" }).click();
  await expect(page.locator(".og-route-community__note[role=status]")).toContainText("Comment sent for review. It will appear after approval.");
  await expect(page.getByRole("list", { name: "Route comments" })).toBeEmpty();
  await page.locator("summary", { hasText: "Report a road condition" }).click();
  await page.getByRole("combobox", { name: "Report a road condition" }).selectOption("rough");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.locator(".og-route-community__note[role=status]")).toContainText("Road condition report sent for review.");

  // Planning mechanics are not something a rider reads before a ride.
  await expect(page.getByText(/Planning follows this line/)).toHaveCount(0);
  await page.getByTestId("ride-page-open").click();
  await expect(page).toHaveURL(/\/$/);
  // The ride keeps the route's own name, distance and time, and Start is already there.
  await expect(page.getByTestId("next-ride-lead")).toContainText(ROUTE_NAME, { timeout: 20_000 });
  await expect(page.getByTestId("next-ride-lead")).not.toContainText(/copy/i);
  const card = page.getByTestId("next-ride-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("17 mi");
  await expect(card).toContainText("58 min");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  // Enabled is not enough: the ride must actually start on the handed-over line.
  await page.getByTestId("start-ride").click();
  await expect(page).toHaveURL(/\/ride$/);
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  // Nothing asked the router to plan this ride again.
  expect(planRequests).toEqual([]);
  expect(lineQuestions).toBe(1);
  expect(consoleErrors).toEqual([]);
});

import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

/** Opens the search and means it: a tap before the page is live is lost, so tap until its shortcuts show. */
async function openSearch(page: Page): Promise<void> {
  await expect(async () => {
    await page.getByPlaceholder("Search map").tap();
    await expect(page.getByRole("region", { name: "Search and ride shortcuts" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

test("the idle map has one front door, with a discoverable loop and free ride", async ({ page }, info) => {
  await page.goto("/?edit");
  const search = page.getByPlaceholder("Search map");
  const choices = page.getByRole("region", { name: "Search and ride shortcuts" });
  await expect(search).toBeVisible();
  await expect(page.getByTestId("planner-sheet")).toBeHidden();
  await expect(page.getByTestId("sheet-handle")).toBeHidden();
  await expect(page.getByTestId("nearby-places-toggle")).toBeHidden();
  await expect(choices).toBeHidden();
  await info.attach("Idle map", { body: await page.screenshot(), contentType: "image/png" });
  await search.tap();
  await expect(choices.getByRole("button", { name: /Plan a loop/ })).toBeVisible();
  await expect(choices.getByRole("button", { name: /Free Ride/ })).toBeVisible();
  await expect(choices.getByRole("button", { name: "Nearby places" })).toBeVisible();
  await info.attach("Search before typing", { body: await page.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(choices).toBeHidden();
  await expect(search).toBeVisible();
});

test("allowing location keeps the idle phone map free of a planner drawer", async ({ page }) => {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await page.goto("/?edit");
  // The GPS-only start has arrived, not just the initial empty HTML.
  await expect(page.getByTestId("clear-ride")).toBeAttached();
  await expect(page.getByTestId("planner-sheet")).toBeHidden();
  await openSearch(page);
  await page.getByText("More ways to ride", { exact: true }).tap();
  await page.getByTestId("open-manual-planner").tap();
  await expect(page.getByTestId("planner-sheet")).toBeVisible();
});

test("typing a destination replaces discovery, and directions stays separate from start", async ({ page }) => {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await page.goto("/?edit");
  const search = page.getByPlaceholder("Search map");
  await search.tap();
  await search.fill("Hawk Mountain Sanctuary");
  await expect(page.getByRole("region", { name: "Search and ride shortcuts" })).toBeHidden();
  await page.getByRole("option", { name: /Hawk Mountain Sanctuary/ }).tap();
  const place = page.getByTestId("place-sheet");
  await expect(place.getByRole("button", { name: "Directions", exact: true })).toBeVisible();
  await expect(page.getByTestId("start-ride")).toBeHidden();
  await place.getByRole("button", { name: "Directions", exact: true }).tap();
  await expect(page.getByTestId("start-ride")).toBeVisible();
  await expect(page).toHaveURL(/\/\?edit=?$/);
});

test("back from a place restores the destination search", async ({ page }) => {
  await page.goto("/?edit");
  const search = page.getByPlaceholder("Search map");
  await search.tap();
  await expect(page.getByRole("region", { name: "Search and ride shortcuts" })).toBeVisible();
  await search.fill("Hawk Mountain");
  await page.getByRole("option", { name: /Hawk Mountain Sanctuary/ }).tap();
  await expect(page.getByTestId("place-sheet")).toBeVisible();
  await page.getByTestId("place-sheet").getByRole("button", { name: /Back to search/ }).tap();
  await expect(search).toHaveValue("Hawk Mountain");
  await expect(search).toBeFocused();
  await expect(page.getByRole("option", { name: /Hawk Mountain Sanctuary/ })).toBeVisible();
});

test("a rider without a destination can preview a one-hour loop", async ({ page }, info) => {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await page.goto("/?edit");
  const requests: Array<{ request: { requestId: string; discovery?: { targetMinutes: number } } }> = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/route-plan") requests.push(request.postDataJSON());
  });
  await openSearch(page);
  await page.getByRole("button", { name: /Plan a loop/ }).tap();
  const time = page.getByRole("group", { name: "How long do you want to ride?" });
  await expect(time).toBeVisible();
  expect(requests).toEqual([]);
  await time.getByRole("button", { name: "1 h", exact: true }).tap();
  await expect(page.getByTestId("start-ride")).toBeVisible();
  // Quick preview and alternate enrichment can send two requests for one plan.
  expect(new Set(requests.map(({ request }) => request.requestId)).size).toBe(1);
  expect(requests.map(({ request }) => request.discovery?.targetMinutes)).toEqual(requests.map(() => 60));
  await info.attach("One-hour loop request with fixture route preview", { body: await page.screenshot(), contentType: "image/png" });
});


test("Search leads to the Library and its Back link restores the rider's filter", async ({ page }, info) => {
  await page.goto("/?edit");
  await openSearch(page);
  await page.getByRole("region", { name: "Search and ride shortcuts" }).getByRole("link", { name: "Library" }).tap();
  const list = page.getByRole("list", { name: "Explore routes" });
  await expect(list).toBeVisible();
  const card = list.getByRole("link").first();
  const name = (await card.locator(".og-explore-card__title").textContent())!.trim();
  await page.getByRole("searchbox", { name: "Search routes" }).fill(name);
  await expect(page).toHaveURL(/search=/);
  const listUrl = page.url();
  await list.getByRole("link").filter({ hasText: name }).first().tap();
  await expect(page.getByTestId("ride-page-start")).toBeVisible();
  await info.attach("Explore route briefing", { body: await page.screenshot(), contentType: "image/png" });
  await page.getByRole("link", { name: "Back to the Library" }).tap();
  await expect(page).toHaveURL(listUrl);
  await expect(page.getByRole("searchbox", { name: "Search routes" })).toHaveValue(name);
});

test("a saved ride opens on the home, then starts only after confirmation", async ({ page }, info) => {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await page.goto("/explore");
  const first = page.getByRole("list", { name: "Explore routes" }).getByRole("link").first();
  const name = (await first.locator(".og-explore-card__title").textContent())!.trim();
  await first.tap();
  await page.getByTestId("ride-page-save").tap();
  await expect(page.getByTestId("ride-page-save")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/?edit");
  await openSearch(page);
  await page.getByRole("region", { name: "Search and ride shortcuts" }).getByRole("link", { name: "Saved rides" }).tap();
  const ride = page.getByRole("button", { name: `Open ${name}`, exact: true });
  await expect(ride).toBeVisible();
  await info.attach("Saved ride in the Library", { body: await page.screenshot(), contentType: "image/png" });
  const routeRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/route-plan") routeRequests.push(request.url());
  });
  await ride.tap();
  await expect(page.getByTestId("next-ride-lead")).toContainText(name, { timeout: 20_000 });
  await expect(page.getByTestId("start-ride")).toBeVisible();
  expect(routeRequests).toEqual([]);
  await expect(page).toHaveURL(/\/$/);
  await info.attach("Saved geometry on the home", { body: await page.screenshot(), contentType: "image/png" });
});

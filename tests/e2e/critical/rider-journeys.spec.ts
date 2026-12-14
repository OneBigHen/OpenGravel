import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

test("the idle map has one front door, with a discoverable loop and free ride", async ({ page }, info) => {
  await page.goto("/");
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

test("typing a destination replaces discovery, and directions stays separate from start", async ({ page }) => {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await page.goto("/");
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
  await expect(page).toHaveURL(/\/$/);
});

test("back from a place restores the destination search", async ({ page }) => {
  await page.goto("/");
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
  await page.goto("/");
  const requests: Array<{ request: { requestId: string; discovery?: { targetMinutes: number } } }> = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/route-plan") requests.push(request.postDataJSON());
  });
  await page.getByPlaceholder("Search map").tap();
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

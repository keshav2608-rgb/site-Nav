import { expect, test } from "@playwright/test";

test("frontend connects to the backend", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("API connected")).toBeVisible();
});

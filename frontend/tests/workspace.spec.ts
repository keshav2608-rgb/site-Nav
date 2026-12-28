import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("account, retrieval, task viewer, controls and approval", async ({ page }) => {
  test.setTimeout(120000);
  const email = `${randomUUID()}@example.test`,
    password = randomUUID();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const click = (name: string) => button(name).click({ timeout: 12000 });
  const see = (text: string) =>
    expect(page.getByText(text, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  const fill = async () => {
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
  };
  const run = async (name: string) => {
    await click("New task");
    await click(name);
    await click("Start task");
  };
  await page.goto("/");
  await click("Create account");
  await fill();
  await click("Create account");
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.getByText(email)).toBeVisible();
  await click("Sign out");
  await expect(other.getByText("Welcome back")).toBeVisible();
  await other.close();
  await fill();
  await click("Sign in");
  await click("Settings");
  const references = page.getByLabel("Share retrieved documents", { exact: false });
  await expect(references).not.toBeChecked();
  await expect(page.getByLabel("Share browser screenshots")).not.toBeChecked();
  await expect(page.getByLabel("Send document text")).not.toBeChecked();
  await references.check();
  await click("Save settings");
  await see("Settings saved");
  await page.reload();
  await click("Settings");
  await expect(references).toBeChecked();
  await references.uncheck();
  await click("Save settings");
  await see("Settings saved");
  await click("Memory");
  await page.locator("textarea").fill("I prefer remote Python positions.");
  await click("Save memory");
  await see("I prefer remote Python positions.");
  await click("Knowledge");
  await page.locator("input[type=file]").setInputFiles({
    name: "profile.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Python and FastAPI remote software engineer."),
  });
  await click("Upload document");
  await see("ready");
  await page.getByLabel("Search documents").fill("Python");
  await click("Search");
  await see("Python and FastAPI remote software engineer.");
  await run("Find internships");
  await expect(page.getByAltText("Browser screenshot")).toBeVisible({ timeout: 20000 });
  await see("Connected");
  await see("Verified results");
  await expect(page.locator(".source")).toHaveCount(5);
  await expect(page.locator(".workspace")).toContainText("profile.txt");
  await click("History");
  let blockSocket = true;
  await page.routeWebSocket("**/ws/tasks/**", (socket) => {
    if (blockSocket) void socket.close();
    else socket.connectToServer();
  });
  await page.locator(".rows button").first().click();
  await see("Verified results");
  const activity = page.getByRole("region", { name: "Execution timeline" });
  const filter = page.getByLabel("Filter activity");
  await filter.selectOption("step.");
  await expect(activity).toContainText("Step 1");
  await expect(activity).not.toContainText("tool started");
  blockSocket = false;
  await see("Connected");
  await filter.selectOption("task.");
  await expect(activity.getByText(/#1 task created/)).toHaveCount(1);
  await click("Repeat task");
  await click("Pause");
  await click("Resume");
  await click("Stop");
  await see("cancelled");
  await run("Fill an application");
  await see("Approval required");
  await expect(page.locator(".proposal")).toContainText("Alex Morgan");
  await click("Toggle expanded view");
  await expect(button("Stop")).toBeVisible();
  await click("Toggle expanded view");
  await click("Approve");
  await see("Verified results");
  await run("Fill an application");
  await see("Approval required");
  await click("Deny");
  await see("failed");
  await filter.selectOption("approval.");
  await expect(activity).toContainText("approval resolved");
  await expect(activity).toContainText("denied");
  await page.setViewportSize({ width: 390, height: 780 });
  await click("Menu");
  await click("Dashboard");
  await click("Switch theme");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390);
});

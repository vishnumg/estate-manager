import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Page } from "@playwright/test";
import { expect, OFR, test, type World } from "./world.ts";

const SHOTS = process.env.SHOTS;
/** Looks at a screen in both sizes: nothing may be wider than the page. */
async function look(page: Page, name: string) {
  for (const [size, width, height] of [["wide", 1440, 900], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name} on ${size}`).toBeLessThanOrEqual(0);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function addProject(page: Page, world: World) {
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "star-atlas" }).click();
  await expect(page.getByLabel("Folder", { exact: true })).toHaveValue(world.project);
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("heading", { name: "star-atlas" })).toBeVisible();
}
const write = async (page: Page, label: string, text: string) => {
  await page.getByRole("textbox", { name: label }).fill(text);
  await page.keyboard.press("Enter");
};

test("first start, a project, and a thread that goes on after the app was away", async ({ page, world }) => {
  await expect(page.getByRole("heading", { name: "Get this computer ready" })).toBeVisible();
  await expect(page.getByText("Not running. Factories need it, threads do not.")).toBeVisible();
  await look(page, "setup");
  await addProject(page, world);
  await look(page, "empty-project");
  await page.goto(`${page.url()}/tasks`);
  await expect(page.getByRole("heading", { name: "This project is not on GitHub" })).toBeVisible();
  await page.goBack();

  await page.getByRole("link", { name: "Start thread" }).click();
  await expect(page.getByRole("option", { name: /opus|sonnet/i }).first()).toBeAttached();
  await look(page, "new-thread");
  await write(page, "Message Claude Code", "run: touch made && echo made it");
  const ask = page.getByRole("region", { name: "Permission" });
  await expect(ask).toContainText("Run touch made && echo made it?");
  await expect(page).toHaveTitle(/^\(1\)/);
  await look(page, "thread-asks");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  const waits = page.getByRole("region", { name: "Needs you" });
  await expect(waits).toContainText("Run touch made && echo made it?");
  await look(page, "inbox-thread");
  await waits.getByRole("button", { name: "Allow" }).click();
  await expect(waits).toContainText("Nothing waits for you.");
  const since = page.getByRole("region", { name: "Since you last looked" });
  await expect(since).toContainText("Claude Code answered");
  await since.getByRole("link").click();
  await expect(page.getByText("It answered: made it")).toBeVisible();
  await expect(ask).toHaveCount(0);
  await page.getByRole("link", { name: "Inbox" }).click();
  await expect(waits).toBeVisible();
  await expect(since).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText("It answered: made it")).toBeVisible();

  await world.stopApp();
  await expect(page.getByText("Estate Manager does not answer.")).toBeVisible();
  await world.startApp();
  await expect(page.getByText("Estate Manager does not answer.")).toHaveCount(0);
  await write(page, "Message Claude Code", "and **more**");
  await expect(page.getByText("That is message 2.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("That is message 2.")).toBeVisible();
  await expect(page.locator(".me")).toHaveCount(2);
  await look(page, "thread");

  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Make a file");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: "Make a file" })).toBeVisible();
});

test("a question, a plan, edits and Stop in a thread", async ({ page, world }) => {
  await addProject(page, world);
  await page.getByRole("link", { name: "New thread" }).click();
  await write(page, "Message Claude Code", "ask");
  await expect(page.getByRole("region", { name: "Question" })).toBeVisible();
  await look(page, "thread-question");
  await page.getByRole("button", { name: /Blue/ }).click();
  await expect(page.locator(".me").last()).toHaveText("Blue");
  await expect(page.getByText(/It answered: .*Blue/)).toBeVisible();

  await page.getByRole("combobox", { name: "What Claude may do" }).selectOption("Edit freely");
  await write(page, "Message Claude Code", `write: ${world.project}/a.txt`);
  await expect(page.locator(".diff .plus").first()).toHaveText("+ one");
  await look(page, "thread-diff");

  await page.getByRole("combobox", { name: "What Claude may do" }).selectOption("Plan first");
  await write(page, "Message Claude Code", "plan");
  const plan = page.getByRole("region", { name: "Plan" });
  await expect(plan).toContainText("Add a page");
  await look(page, "thread-plan");
  await plan.getByRole("button", { name: "Approve plan" }).click();
  await expect(page.getByText("Plan approved")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "What Claude may do" })).toHaveValue("default");

  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await write(page, "Message Claude Code", "slow");
  await expect(page.getByText("Slowly one")).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.locator(".feed").getByText("Stopped")).toBeVisible();
});

test("a workstream: approval, delivery, and work that was cut off", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  await addProject(page, world);
  await expect(page.getByText("Factory runtime is off")).toBeVisible();
  await world.startOfrd();
  await expect(page.getByText("Factory runtime is off")).toHaveCount(0);

  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByLabel("Folder", { exact: true })).toHaveValue(world.factory);
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("region", { name: "How work moves" })).toBeVisible();
  await page.getByRole("link", { name: "Factories" }).click();
  await expect(page.getByRole("region", { name: "small" })).toContainText("Plans a change, asks, and makes it.");
  await look(page, "factories");

  await page.getByRole("link", { name: "New workstream" }).click();
  await page.getByLabel("What should it do?").fill("Add a page\nfinish: plan | | Add a page");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
  await page.getByLabel("Value for MAP_TOKEN").fill("map-secret-1\n");
  await look(page, "new-workstream");
  await page.getByRole("button", { name: "Save and start" }).click();
  const ask = page.getByRole("region", { name: "Question" });
  await expect(ask).toContainText("Approve this plan?");
  await expect(page.getByText("Waiting: plan")).toBeVisible();
  await expect(page.getByRole("region", { name: "plan" })).toContainText("One new page, and no other change.");
  await look(page, "workstream-approval");
  await ask.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Now: build")).toBeVisible();
  await expect(page.getByRole("region", { name: "build" })).toContainText("Making the page.");
  await look(page, "workstream-running");
  await expect(page.getByText("The new page is ready.")).toBeVisible();
  await expect(page.getByText("✓ build")).toBeVisible();
  const delivered = page.getByRole("region", { name: "Delivered" });
  const star = delivered.getByRole("img", { name: "The star" });
  await expect.poll(() => star.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await expect(delivered.getByRole("group", { name: "All maps" })).toContainText("star maps.bin, 7 bytes, version 2");
  await expect(delivered.getByRole("group", { name: "The page online" }).getByRole("link", { name: "Open" })).toHaveAttribute("href", "https://example.com/stars");
  const [save] = await Promise.all([page.waitForEvent("download"), delivered.getByRole("group", { name: "All maps" }).getByRole("link", { name: "Download" }).click()]);
  expect(save.suggestedFilename()).toBe("star maps.bin");
  expect(readFileSync(await save.path())).toEqual(Buffer.from("\xff\x00\x01star", "latin1"));
  const [shown] = await Promise.all([page.waitForEvent("popup"), delivered.getByRole("group", { name: "The star" }).getByRole("link", { name: "Open" }).click()]);
  await expect(shown.locator("path")).toBeVisible();
  expect(await shown.title()).not.toBe("ran");
  await shown.close();
  await look(page, "workstream-done");
  await page.getByRole("region", { name: "build" }).getByRole("link", { name: "Open the full run" }).click();
  await expect(page.getByText("Container ready: ubuntu:24.04")).toBeVisible();
  await look(page, "run");

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const secret = page.getByRole("row", { name: /MAP_TOKEN/ });
  await expect(secret).toContainText("small factory");
  await expect(page.getByRole("row", { name: /CLAUDE_CODE_OAUTH_TOKEN/ })).toContainText("Set where ofr starts");
  await look(page, "secrets");
  await page.getByRole("button", { name: "Remove MAP_TOKEN" }).click();
  await page.getByRole("button", { name: "Remove for good" }).click();
  await expect(secret).toContainText("Missing");
  await page.getByRole("button", { name: "Add a secret" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("not a name");
  await page.getByRole("textbox", { name: "Value" }).fill("map-secret-2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("cannot name a secret");
  await page.getByRole("textbox", { name: "Name" }).fill("MAP_TOKEN");
  await look(page, "secret-new");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(secret).toContainText("Everything");
  await expect(secret).toContainText("Set");
  expect(await page.content()).not.toContain("map-secret");
  expect(world.said).not.toContain("map-secret");
  expect(world.savedByApp()).not.toContain("map-secret");

  await page.getByRole("link", { name: "New workstream" }).click();
  await page.getByLabel("What should it do?").fill("Add a page again\nfinish: plan | | Add a page");
  await page.getByRole("button", { name: "Start" }).click();
  await ask.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Now: build")).toBeVisible();
  await world.killOfrd();
  await expect(page.getByText("This is how it was last seen.")).toBeVisible();
  await world.startOfrd();
  const cut = page.getByRole("region", { name: "Interrupted" });
  await expect(cut).toContainText("Interrupted during build");
  await look(page, "workstream-interrupted");
  await page.getByRole("link", { name: "Estate Manager" }).click();
  await look(page, "project");
  await page.getByRole("link", { name: "Runs", exact: true }).click();
  await expect(page.getByRole("row")).toHaveCount(3);
  await look(page, "runs");
  await page.getByRole("combobox", { name: "State" }).selectOption("Delivered");
  await expect(page.getByRole("row")).toHaveCount(2);
  await page.getByRole("link", { name: "Add a page", exact: true }).click();
  await expect(page.getByText("The new page is ready.")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("combobox", { name: "State" })).toHaveValue("done");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  await expect(page.getByRole("region", { name: "Add a page again" })).toContainText("Add a page again was interrupted");
  await look(page, "inbox");
  await page.getByRole("link", { name: "Open", exact: true }).click();
  await cut.getByLabel("Anything it should know?").fill("Take your time");
  await cut.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".feed").getByText("Try again: Take your time")).toBeVisible();
  await expect(cut).toHaveCount(0);
  await expect(page.getByText("Now: build")).toBeVisible();
  await world.killOfrd();
  await world.startOfrd();
  await cut.getByRole("button", { name: "Stop here" }).click();
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(ask).toContainText("Approve this plan?");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Nothing waits for you.")).toBeVisible();
  await page.goBack();
  await expect(page.getByText("Now: build")).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator(".feed").getByText(/^Stopped/)).toBeVisible();
});

test("work that reaches its limit asks", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "small" }).click();
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("heading", { name: "small" })).toBeVisible();

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Spending" }).click();
  const row = page.getByRole("row", { name: /small/ });
  await expect(row).toContainText("$150");
  await page.getByRole("button", { name: "Change the limits of small" }).click();
  await page.getByLabel("One workstream").fill("0");
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByLabel("One workstream").fill("$1");
  await page.getByLabel("Each month").fill("");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("None$1");

  await page.getByRole("link", { name: "New workstream" }).click();
  await expect(page.getByText("Stops and asks at $1.")).toBeVisible();
  await page.getByLabel("What should it do?").fill("Draw a map\ncost: 2\nfinish: plan | | Draw a map");
  await page.getByLabel("Value for MAP_TOKEN").fill("x");
  await page.getByRole("button", { name: "Save and start" }).click();
  const limit = page.getByRole("form", { name: "Spending limit" });
  await expect(limit).toContainText("This has reached its $1 limit. Keep going?");
  await expect(limit).toContainText("Spent $2.00.");
  await look(page, "workstream-limit");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  await expect(page.getByText("Draw a map has reached its $1 limit")).toBeVisible();
  await expect(page.getByRole("button", { name: "Raise to $3" })).toBeVisible();
  await look(page, "inbox-limit");
  await page.goBack();
  await limit.getByLabel("New limit, in $").fill("1.5");
  await expect(limit.getByRole("button", { name: "Raise" })).toBeDisabled();
  await limit.getByLabel("New limit, in $").fill("10");
  await limit.getByRole("button", { name: "Raise to $10" }).click();
  await expect(page.locator(".feed").getByText("Limit raised to $10")).toBeVisible();
  await expect(page.getByRole("region", { name: "Question" })).toContainText("Approve this plan?");
  await expect(page.locator(".talk > .side")).toContainText("$4.00 of $10");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Spending" }).click();
  await expect(row).toContainText("$4.00");
  await look(page, "spending");
});

test("a factory: what it does, its files, and what starts it", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "small" }).click();
  await page.getByRole("button", { name: "Add factory" }).click();
  const moves = page.getByRole("region", { name: "How work moves" });
  await expect(moves.getByRole("listitem")).toHaveText(["planby plannercan ask you", "buildby builder", "tidyby builder"]);
  await expect(page.getByRole("region", { name: "Missing secrets" })).toContainText("MAP_TOKEN");
  await expect(page.getByRole("region", { name: "Spending" })).toContainText("$10 a workstream");
  await look(page, "factory");

  const tabs = page.getByRole("navigation", { name: "Factory" });
  await tabs.getByRole("link", { name: "Files" }).click();
  const text = page.getByRole("textbox", { name: "factory.yaml" });
  await expect(text).toHaveValue(/name: small/);
  await text.fill((await text.inputValue()).replace("Plans a change, asks, and makes it.", "Makes maps.").replace("worker: planner", "worker: nobody"));
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText(/^Not saved, because the factory would not work:\s+factory.yaml.*nobody/);
  await look(page, "factory-files");
  await text.fill((await text.inputValue()).replace("worker: nobody", "worker: planner"));
  await page.getByRole("link", { name: "workers/planner/worker.md" }).click();
  await page.getByRole("textbox", { name: "workers/planner/worker.md" }).fill("---\ndescription: Plans maps.\nworkerRole: custom\n---\nYou plan maps.\n");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "workers/planner/worker.md" })).toHaveValue(/You plan maps/);
  await page.getByRole("button", { name: "Save 2 files" }).click();
  await expect(page.getByText("Saved. New workstreams use it.")).toBeVisible();
  expect(readFileSync(`${world.factory}/factory.yaml`, "utf8")).toContain("Makes maps.");
  expect(readFileSync(`${world.factory}/workers/planner/worker.md`, "utf8")).toContain("You plan maps.");
  // Somebody else's change is not overwritten.
  await page.getByRole("textbox", { name: "workers/planner/worker.md" }).fill("---\nworkerRole: custom\n---\nMine.\n");
  writeFileSync(`${world.factory}/workers/planner/worker.md`, "---\nworkerRole: custom\n---\nTheirs.\n");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("changed since it was read");
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("textbox", { name: "workers/planner/worker.md" })).toHaveValue(/Theirs/);

  await tabs.getByRole("link", { name: "Starts by itself" }).click();
  const tidy = page.getByRole("region", { name: "Weekly tidy-up" });
  await expect(tidy).toContainText(/Every (Sunday|Monday|Tuesday), \d+:30 [AP]M. Starts with tidy/);
  await expect(tidy).toContainText("Not started yet");
  await look(page, "factory-starts");
  await tidy.getByRole("button", { name: "Pause" }).click();
  await expect(tidy).toContainText("Paused");
  await expect(tidy).not.toContainText("Next:");
  await tidy.getByRole("button", { name: "Resume" }).click();
  await expect(tidy).toContainText("Next:");
  await world.killOfrd();
  world.sleepForWeeks(2);
  await world.startOfrd();
  const missed = page.getByRole("region", { name: "Missed: Weekly tidy-up" });
  await expect(missed).toContainText("Weekly tidy-up did not start 2 times");
  await look(page, "factory-missed");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  await page.getByRole("region", { name: "Missed: Weekly tidy" }).getByRole("button", { name: "Skip" }).click();
  await expect(page.getByText("Nothing waits for you.")).toBeVisible();
  await page.goBack();
  await expect(missed).toHaveCount(0);
  await tidy.getByRole("button", { name: "Run now" }).click();
  // It starts without the check that the form makes, so it asks.
  await expect(page.getByRole("region", { name: "Interrupted" })).toContainText("MAP_TOKEN");
  await expect(page.getByText("Started by the automation weekly-tidy")).toBeVisible();
  await page.getByRole("button", { name: "Stop here" }).click();
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("link", { name: "small" }).click();
  await tabs.getByRole("link", { name: "Starts by itself" }).click();
  await expect(tidy).toContainText("Last: just now");
  await tabs.getByRole("link", { name: "Overview" }).click();
  await page.getByRole("button", { name: "Remove factory" }).click();
  await page.getByRole("button", { name: "Remove small" }).click();
  await expect(page.getByText("None yet. Describe one")).toBeVisible();
});

test("a factory from GitHub and its new versions", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  world.pushToGitHub("some-one/factories", "maps", world.factory);
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByLabel("Repository and folder").fill("some-one/nothing");
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("alert")).toContainText("could not read some-one/nothing from GitHub");
  await page.getByLabel("Repository and folder").fill("https://github.com/some-one/factories/tree/main/maps");
  await look(page, "factory-add");
  await page.getByRole("button", { name: "Add factory" }).click();
  const version = page.getByRole("region", { name: "Version" });
  await expect(version).toContainText("Updates by itself when main changes.");
  await expect(version.getByRole("link")).toHaveAttribute("href", "https://github.com/some-one/factories/tree/main/maps");
  await version.getByRole("button", { name: "Look for a new version" }).click();
  await expect(version).toContainText("This is the newest version.");
  await version.getByRole("button", { name: "Turn off automatic updates" }).click();
  await expect(version).toContainText("Stays as it is until you update it from main.");

  const yaml = `${world.factory}/factory.yaml`;
  const good = readFileSync(yaml, "utf8");
  writeFileSync(yaml, good.replace("worker: planner", "worker: nobody"));
  world.pushToGitHub("some-one/factories", "maps", world.factory);
  await version.getByRole("button", { name: "Look for a new version" }).click();
  await expect(version).toContainText("The newest version cannot be used");
  await expect(version).toContainText("no worker named `nobody`");
  await look(page, "factory-github-problem");
  writeFileSync(yaml, good.replace("Plans a change, asks, and makes it.", "Makes maps."));
  world.pushToGitHub("some-one/factories", "maps", world.factory);
  await version.getByRole("button", { name: /Look for a new version|Update now/ }).click();
  await expect(page.getByText("Makes maps.")).toBeVisible();
  await expect(version).toContainText("This is the newest version.");
  await look(page, "factory-github");

  await page.getByRole("navigation", { name: "Factory" }).getByRole("link", { name: "Files" }).click();
  await expect(page.getByRole("textbox", { name: "factory.yaml" })).not.toBeEditable();
  await expect(page.getByRole("link", { name: "Open this file on GitHub" })).toHaveAttribute("href", "https://github.com/some-one/factories/blob/main/maps/factory.yaml");
});

test("keys that the computer has already are offered, and saved with one press", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  writeFileSync(`${world.home}/.bashrc`, "echo Welcome\nexport MAP_TOKEN=map-secret-1\n");
  mkdirSync(`${world.home}/.local/share/superqode-web`, { recursive: true });
  writeFileSync(`${world.home}/.local/share/superqode-web/web-settings.json`, JSON.stringify({ factory_secrets: ["MAP_TOKEN@factory:/x/small"] }));
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByLabel("Folder", { exact: true })).toHaveValue(world.factory);
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("region", { name: "How work moves" })).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const found = page.getByRole("region", { name: "Found on this computer" });
  await expect(found.getByRole("group", { name: "MAP_TOKEN" })).toHaveCount(2);
  await expect(found).toContainText("Saved in SuperQode Web, for the factory small");
  await look(page, "secrets-found");
  await page.getByRole("link", { name: "New workstream" }).click();
  await page.getByLabel("What should it do?").fill("finish: plan | | Add a page");
  await look(page, "workstream-found");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
  await found.getByRole("group", { name: "MAP_TOKEN" }).filter({ hasText: "Set in your terminal" }).getByRole("button", { name: "Use it" }).click();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  await expect(found).toHaveCount(0);
  expect(world.said).not.toContain("map-secret-1");
});

test("a secret for one project", async ({ page, world }) => {
  test.skip(!OFR, "Set OFR_BIN to the folder with ofrd and stub-claude.");
  execFileSync("git", ["init", "-q", world.project]);
  execFileSync("git", ["-C", world.project, "remote", "add", "origin", "https://github.com/Some-One/Star-Atlas.git"]);
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Project settings" }).click();
  const mine = page.getByRole("region", { name: "Secrets for this project" });
  await mine.getByRole("button", { name: "Add a secret" }).click();
  await mine.getByRole("textbox", { name: "Name" }).fill("MAP_TOKEN");
  await mine.getByRole("textbox", { name: "Value" }).fill("one\ntwo");
  await mine.getByRole("button", { name: "Save" }).click();
  await expect(mine).toContainText("Used here instead of the shared one");
  await look(page, "project-settings");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("row", { name: /MAP_TOKEN/ })).toContainText("star-atlas project");
  await page.getByRole("button", { name: "Replace MAP_TOKEN" }).click();
  await page.getByRole("textbox", { name: "Value" }).fill("three");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("textbox", { name: "Value" })).toHaveCount(0);
});

test("alerts, when one looks elsewhere", async ({ page, world }) => {
  await page.context().grantPermissions(["notifications"]);
  await page.addInitScript(() => {
    const shown: string[] = [];
    class Alert {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string) {
        shown.push(title);
      }
    }
    Object.assign(window, { Notification: Alert, shown });
    document.hasFocus = () => false;
  });
  await page.reload();
  await addProject(page, world);
  await page.getByRole("link", { name: "Inbox" }).click();
  await page.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(page.getByRole("button", { name: "Alerts are on" })).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "New thread" }).click();
  await write(page, "Message Claude Code", "run: touch one");
  await expect(page.getByRole("region", { name: "Permission" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shown: string[] }).shown)).toEqual(["Run touch one?"]);
  await page.reload();
  await expect(page.getByRole("region", { name: "Permission" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { shown: string[] }).shown)).toEqual([]);
});

test("the phone menu, and keys that do not fit", async ({ page, world, browser }) => {
  await addProject(page, world);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Factories" })).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu-phone.png` });
  await page.getByRole("link", { name: "Factories" }).click();
  await expect(page.getByRole("link", { name: "Factories" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Factories" })).toBeVisible();

  const stranger = await browser.newContext();
  const other = await stranger.newPage();
  expect((await other.goto(world.url))?.status()).toBe(401);
  await stranger.close();
});

const cards = (page: Page) => page.getByRole("list", { name: "Stages", exact: true }).getByRole("listitem");

test("a factory that Claude drafts, changed in forms and saved on this computer", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  await world.startOfrd();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories", exact: true }).click();
  await page.getByRole("link", { name: "New factory" }).click();
  await look(page, "new-factory");
  await page.getByLabel("In your own words").fill(
    "file: automations/weekly-notes/automation.md | ---\\ndisplayName: Weekly notes\\ntriggers:\\n  - provider: schedule\\n    event: cron_fired\\n    schedule: {name: weekly, cron: \"0 16 * * 5\"}\\n---\\nWrite the notes.\\n",
  );
  await page.getByLabel("Its name").fill("Release notes");
  await expect(page.getByText("Its files call it release-notes.")).toBeVisible();
  await page.getByRole("button", { name: "Only on this computer" }).click();
  await page.getByRole("button", { name: "Draft it" }).click();

  // What Claude writes shows by itself, and Claude can ask ofr about it.
  await expect(page.getByRole("heading", { name: "release-notes" })).toBeVisible();
  await expect(page.getByText(/It answered: .*created/)).toBeVisible();
  await page.getByRole("link", { name: "Starts by itself" }).click();
  await expect(page.getByRole("region", { name: "Weekly notes" })).toContainText("Fridays, 4:00 PM");
  await write(page, "Tell Claude what to change", "check");
  await expect(page.getByText("It answered: No errors.")).toBeVisible();
  await look(page, "draft-starts");
  await page.getByRole("region", { name: "Weekly notes" }).getByRole("button", { name: "Change" }).click();
  const start = page.getByRole("form", { name: "Weekly notes" });
  await start.getByLabel("Day").selectOption("Weekdays");
  await start.getByLabel("Time").fill("09:30");
  await start.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("region", { name: "Weekly notes" })).toContainText("Weekdays, 9:30 AM");

  // Stages and workers, in forms.
  await page.getByRole("link", { name: "Stages", exact: true }).click();
  await expect(cards(page)).toHaveText([/Make/, /Review/, /Reply/]);
  await page.getByRole("button", { name: "Add a stage" }).click();
  const adding = page.getByRole("form", { name: "Add a stage" });
  await adding.getByLabel("Name").fill("Collect");
  await adding.getByLabel("Comes before").selectOption("Make");
  await adding.getByLabel("What it does").fill("List what was merged.");
  await adding.getByRole("button", { name: "Add stage" }).click();
  await expect(cards(page)).toHaveText([/Collect/, /Make/, /Review/, /Reply/]);
  await cards(page).getByRole("link", { name: "Make by" }).click();
  const make = page.getByRole("form", { name: "Make" });
  await make.getByLabel("What it does here").fill("Write the notes.");
  await make.getByLabel("Ask me before it goes on").check();
  await look(page, "draft-stage");
  await make.getByRole("button", { name: "Keep changes" }).click();
  await expect(cards(page).nth(1)).toContainText("asks you");
  await expect(make.getByLabel("When").first()).toHaveValue("The person approved.");
  await expect(page.getByText("No errors", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Workers" }).click();
  await page.getByRole("link", { name: "reviewer" }).click();
  const reviewer = page.getByRole("form", { name: "reviewer" });
  await reviewer.getByLabel("Instructions").fill("Be strict.");
  await reviewer.getByLabel(/^Model/).selectOption("Haiku");
  await look(page, "draft-worker");
  await reviewer.getByRole("button", { name: "Keep changes" }).click();
  await expect(reviewer.getByRole("button", { name: "Keep changes" })).toBeDisabled();

  // An error is shown where it is, and nothing is saved with it.
  await page.getByRole("link", { name: "Files", exact: true }).click();
  const file = page.getByRole("textbox", { name: "factory.yaml" });
  await expect(file).toHaveValue(/collect:/);
  const good = await file.inputValue();
  await file.fill(good.replace("to: make", "to: nowhere"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^\d errors?$/)).toBeVisible();
  await page.getByRole("link", { name: "Stages", exact: true }).click();
  await expect(page.getByRole("region", { name: "What is wrong" })).toContainText("nowhere");
  await look(page, "draft-error");
  await page.getByRole("region", { name: "What is wrong" }).getByRole("link").first().click();
  await file.fill(good);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No errors", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Quality" }).click();
  await expect(page.getByText("It does not improve itself")).toBeVisible();
  await look(page, "draft-quality");

  await page.getByRole("link", { name: "Save", exact: true }).click();
  await expect(page.getByText("Valid Open Factory Spec")).toBeVisible();
  await look(page, "draft-save");
  await page.getByRole("button", { name: "Save it here" }).click();
  await expect(page.getByRole("region", { name: "How work moves" })).toContainText("collect");
  expect(readFileSync(`${world.home}/factories/release-notes/workers/reviewer/worker.md`, "utf8")).toContain("Be strict.");

  // Later changes start from what the factory is then.
  writeFileSync(`${world.home}/factories/release-notes/workers/maker/worker.md`, "---\ndescription: Writes.\nworkerRole: custom\n---\nWrite well.\n");
  await page.getByRole("button", { name: "Change with Claude" }).click();
  await expect(page.getByText("Changes to a factory")).toBeVisible();
  await page.getByRole("link", { name: "Workers" }).click();
  await page.getByRole("link", { name: "maker" }).click();
  await expect(page.getByLabel("Instructions")).toHaveValue("Write well.");
  await page.getByRole("link", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Nothing new to save" })).toBeDisabled();
  await page.getByRole("button", { name: "Delete draft" }).click();
  await page.getByRole("button", { name: "Delete it" }).click();
  await expect(page.getByRole("region", { name: "release-notes" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Drafts" })).toHaveCount(0);
});

test("a factory goes to GitHub as a pull request, and so do its changes", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  mkdirSync(`${world.home}/readme`);
  writeFileSync(`${world.home}/readme/README.md`, "# Factories\n");
  world.pushToGitHub("ann/factories", ".", `${world.home}/readme`);
  await world.signInToGitHub();
  await world.startOfrd();
  await page.reload();
  await addProject(page, world);
  await page.goto(`${world.url}/drafts/new`);
  await page.getByLabel("Its name").fill("maps");
  await page.getByLabel("Repository").fill("ann/nothing");
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("alert")).toContainText("ann/nothing could not be read from GitHub");
  await page.getByLabel("Repository").fill("https://github.com/ann/factories");
  await page.getByRole("button", { name: "Start" }).click();

  // With a repository of its own, it improves itself from the start.
  await expect(page.getByText("No errors", { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Stages apart" })).toContainText("Improve");
  await page.getByRole("link", { name: "Quality" }).click();
  await expect(page.getByRole("region", { name: "It improves itself" })).toContainText("off until you turn it on");
  await look(page, "draft-improves");
  await page.getByRole("link", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  const saved = page.getByRole("region", { name: "Saved" });
  await expect(saved.getByRole("link", { name: "Open the pull request" })).toHaveAttribute("href", "https://github.com/ann/factories/pull/1");
  expect(world.pulls()).toContain("Add the factory maps");
  await look(page, "draft-saved");

  // More changes join the pull request while it is open.
  await page.getByRole("link", { name: "Workers" }).click();
  await page.getByRole("link", { name: "maker" }).click();
  await page.getByLabel("Instructions").fill("Draw maps.");
  await page.getByRole("button", { name: "Keep changes" }).click();
  await page.getByRole("link", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Add to the pull request" }).click();
  await expect(page.getByRole("button", { name: "Nothing new to save" })).toBeVisible();
  expect(world.pulls().match(/^create$/gm)).toHaveLength(1);

  world.mergeOnGitHub("ann/factories");
  await saved.getByRole("button", { name: "It is merged, add it" }).click();
  await expect(page.getByRole("region", { name: "Version" })).toBeVisible();
  await page.getByRole("button", { name: "Change with Claude" }).click();
  await page.getByRole("link", { name: "Workers" }).click();
  await page.getByRole("link", { name: "maker" }).click();
  await expect(page.getByLabel("Instructions")).toHaveValue("Draw maps.");
  await page.getByLabel("Instructions").fill("Draw better maps.");
  await page.getByRole("button", { name: "Keep changes" }).click();
  await page.getByRole("link", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(saved.getByRole("link", { name: "Open the pull request" })).toHaveAttribute("href", "https://github.com/ann/factories/pull/2");
  expect(world.pulls()).toContain("Change the factory maps");
});

test("the app on a phone, signed in with a code and signed out again", async ({ page, world }) => {
  await world.installTailscale();
  await page.reload();
  await addProject(page, world);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Phone and alerts" }).click();
  await expect(page.getByText("Turn on a way in first.")).toBeVisible();
  await page.getByRole("group", { name: "Cloudflare" }).getByRole("button", { name: "Set up" }).click();
  await look(page, "remote-cloudflare");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("group", { name: "Tailscale" }).getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("group", { name: "Tailscale" })).toContainText(`https://${world.tailnet}`);
  await page.getByRole("button", { name: "Add a device" }).click();
  const invite = page.getByRole("region", { name: "Add a device" });
  await expect(invite.getByRole("img", { name: "Code to scan" })).toBeVisible();
  await look(page, "remote-code");
  const address = (await invite.getByRole("code").textContent()) ?? "";

  await world.phone(async (phone) => {
    await phone.goto(`https://${world.tailnet}/`);
    await expect(phone.getByRole("heading", { name: "This device is not signed in" })).toBeVisible();
    await phone.goto(address);
    await phone.getByRole("button", { name: "Sign in" }).click();
    await expect(phone.getByRole("heading", { name: "star-atlas" })).toBeVisible();
    // The code is gone from the computer's page, and the phone is there.
    await expect(invite).toHaveCount(0);
    const device = page.getByRole("group", { name: "Android, Chrome" });
    await expect(device).toContainText("over Tailscale");
    await look(page, "remote-devices");

    // What happens on the computer shows on the phone, which can answer.
    await page.goto(`${world.url}/`);
    await page.getByRole("link", { name: "Start thread" }).click();
    await write(page, "Message Claude Code", "run: touch made && echo made it");
    await phone.goto(`https://${world.tailnet}/inbox`);
    await phone.getByRole("button", { name: "Allow" }).click();
    await expect(page.getByText("It answered: made it")).toBeVisible();

    await phone.goto(`https://${world.tailnet}/settings/phone`);
    await expect(phone.getByText("Devices are added on the computer itself.")).toBeVisible();
    await expect(phone.getByRole("button", { name: "Turn on alerts here" })).toBeVisible();
    await expect(phone.getByRole("group", { name: "Tailscale" }).getByRole("button")).toHaveCount(0);
    const refused = await phone.evaluate(async () => (await fetch("/api/remote/invites", { method: "POST", headers: { "content-type": "application/json" }, body: '{"way":"tailscale"}' })).status);
    expect(refused).toBe(403);
    if (SHOTS) await phone.screenshot({ path: `${SHOTS}/remote-on-phone.png` });
    expect(await phone.evaluate(async () => (await fetch("/sw.js")).status)).toBe(200);
    await phone.getByRole("checkbox", { name: "a thread finishes its turn" }).check();

    await page.goto(`${world.url}/settings/phone`);
    await expect(page.getByRole("checkbox", { name: "a thread finishes its turn" })).toBeChecked();
    await device.getByRole("button", { name: "Sign out" }).click();
    await expect(device).toHaveCount(0);
    await expect(phone.getByText("does not answer")).toBeVisible();
    await phone.reload();
    await expect(phone.getByRole("heading", { name: "This device is not signed in" })).toBeVisible();
    await page.getByRole("group", { name: "Tailscale" }).getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByText("Turn on a way in first.")).toBeVisible();
    await phone.reload();
    await expect(phone.getByText("This address is not allowed.")).toBeVisible();
  });
});

test("the runtime: its log, its containers and its defaults", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  await world.installService();
  await world.startOfrd();
  await page.reload();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByLabel("Folder", { exact: true }).fill(world.factory);
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("region", { name: "How work moves" })).toBeVisible();
  await page.getByRole("link", { name: "New workstream" }).click();
  await page.getByLabel("What should it do?").fill("Add a page\nfinish: plan | | Add a page");
  await page.getByLabel("Value for MAP_TOKEN").fill("map-secret-1");
  await page.getByRole("button", { name: "Save and start" }).click();
  await expect(page.getByRole("region", { name: "Question" })).toContainText("Approve this plan?");

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Runtime" }).click();
  await expect(page.getByText("Running, version")).toBeVisible();
  const work = page.getByRole("region", { name: "Containers" }).getByRole("group", { name: "Add a page" });
  await expect(work).toContainText(/plan, (awake|asleep), .*B/);
  await page.getByLabel("Runs that work at the same time").fill("5");
  await look(page, "runtime");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved. Restart the runtime to use them.")).toBeVisible();
  expect(readFileSync(`${world.home}/ofrd.toml`, "utf8")).toMatch(/min_free_disk_gb = 0\nruns_at_once = 5\n$/);
  await page.getByRole("button", { name: "Show log" }).click();
  await expect(page.getByText("ofrd: listening on its socket")).toBeVisible();
  await page.getByRole("button", { name: "Restart", exact: true }).click();
  await expect.poll(() => existsSync(`${world.home}/restarts`)).toBe(true);
  await expect(page.getByRole("button", { name: "Restart", exact: true })).toBeEnabled();
  await work.getByRole("button", { name: "Stop it" }).click();
  await expect(work).toHaveCount(0);
  await world.killOfrd();
  await expect(page.getByText("Not running")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
});

test("connections: a public address, Slack, Linear, Infisical and Langfuse", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  await world.installService();
  await world.startOfrd();
  await page.goto(`${world.url}/settings/connections`);
  const service = (name: string) => page.getByRole("region", { name });
  await expect(service("GitHub")).toContainText("Not signed in");
  await service("Slack").getByRole("button", { name: "Set up" }).click();
  await expect(service("Slack")).toContainText("Slack needs the public address first.");
  await service("Slack").getByRole("button", { name: "Close" }).click();

  await service("Public address").getByRole("button", { name: "Set up" }).click();
  await service("Public address").getByLabel("Address").fill("hooks.example.com");
  await service("Public address").getByRole("button", { name: "Save" }).click();
  await expect(service("Public address").getByRole("alert")).toContainText("Give the address alone");
  await service("Public address").getByLabel("Address").fill("https://hooks.example.com");
  await service("Public address").getByRole("button", { name: "Save" }).click();
  await expect(service("Public address")).toContainText("once the runtime has started again");

  await service("Slack").getByRole("button", { name: "Set up" }).click();
  await expect(service("Slack")).toContainText("request_url: https://hooks.example.com/hooks/slack");
  await look(page, "connections-slack");
  await service("Slack").getByLabel("Signing secret").fill("signing-1");
  await service("Slack").getByLabel("Bot token").fill("xoxb-1");
  await service("Slack").getByRole("button", { name: "Save" }).click();
  await expect(service("Slack")).toContainText("Set up. No factory listens yet.");

  await service("Linear").getByRole("button", { name: "Set up" }).click();
  await expect(service("Linear")).toContainText("https://hooks.example.com/hooks/linear");
  const link = new URL((await service("Linear").getByRole("link", { name: "create the application" }).getAttribute("href")) ?? "");
  expect(JSON.parse(link.searchParams.get("manifest") ?? "").oauth).toMatchObject({ redirect_uris: ["https://hooks.example.com"], grant_types: ["authorization_code", "client_credentials"] });
  await look(page, "connections-linear");
  await service("Linear").getByLabel("Client ID").fill("client-1");
  await service("Linear").getByLabel("Client secret").fill("secret-1");
  await expect(service("Linear").getByRole("button", { name: "Save" })).toBeDisabled();
  await service("Linear").getByLabel("Signing secret").fill("signing-1");
  await service("Linear").getByRole("button", { name: "Save" }).click();
  await expect(service("Linear")).toContainText("Set up. No factory listens yet.");

  await service("Infisical").getByRole("button", { name: "Set up" }).click();
  await service("Infisical").getByLabel("Project ID").fill("p1");
  await service("Infisical").getByLabel("Client ID").fill("id-1");
  await service("Infisical").getByLabel("Client secret").fill("secret-1");
  await look(page, "connections-infisical");
  await service("Infisical").getByRole("button", { name: "Save" }).click();
  await expect(service("Infisical")).toContainText("On, prod of project p1");
  await service("Langfuse").getByRole("button", { name: "Set up" }).click();
  await service("Langfuse").getByLabel("Project ID").fill("p2");
  await service("Langfuse").getByLabel("Secret key").fill("sk-lf-1");
  await service("Langfuse").getByRole("button", { name: "Save" }).click();
  await expect(service("Langfuse")).toContainText("On, https://cloud.langfuse.com");
  await look(page, "connections");
  expect(readFileSync(`${world.home}/ofrd.env`, "utf8")).toContain("LANGFUSE_SECRET_KEY='sk-lf-1'");

  await service("Langfuse").getByRole("button", { name: "Manage" }).click();
  await service("Langfuse").getByRole("button", { name: "Turn off" }).click();
  await expect(service("Langfuse")).toContainText("Off");
  expect(readFileSync(`${world.home}/ofrd.toml`, "utf8")).not.toContain("langfuse");
});

/** A factory that draws badly, and whose improver knows how to do it better. */
const drawer: Record<string, string> = {
  "factory.yaml": `schemaVersion: "0.1"
name: drawer
description: Draws a star.
codeForges: [github]
repositories:
  - {owner: ann, name: factories, deferred: true}
workerDefaults:
  model: stub-model
  runner: plain
blueprint:
  worker: foreman
  start:
    to: draw
  stages:
    draw:
      worker: artist
      prompt: |
        shell: echo bad
        sleep: 2
        cost: 0.5
        say: finish: end | bad
      to: end
    improve:
      worker: improver
      prompt: |
        shell: cd /workspace/factories && git config --global user.name a && git config --global user.email a@b && git switch -qC idea && sed -i 's/echo bad/echo good/; s/0.5/0.25/' drawer/factory.yaml && git commit -qam idea
        shell: cd /workspace/factories && factory-compare HEAD > /tmp/out 2>&1; echo "exit $?" >> /tmp/out
        file: /tmp/out
        say: finish: end | Opened https://github.com/ann/factories/pull/7
      to: end
`,
  "runners/plain.yaml": "platform:\n  os: linux\n  linux:\n    dockerImage: IMAGE\n",
  "workers/foreman/worker.md": "---\nworkerRole: foreman\n---\nYou lead.\n",
  "workers/artist/worker.md": "---\ndescription: Draws.\nworkerRole: custom\n---\nYou draw.\n",
  "workers/improver/worker.md": "---\ndescription: Improves.\nworkerRole: custom\nrequiredRepos:\n  - {owner: ann, name: factories}\nx-comparisons: run\n---\nYou improve.\n",
  "scorers/whole/scorer.md": "---\nname: Whole star\ndescription: The star has all its points.\nscopeMode: task\nlabels:\n  - {value: pass, score: 1}\n  - {value: miss, score: 0}\npassingScore: 1\n---\nscore: miss | a point is gone\n",
};

test("an improvement round, from the first test task to a new version", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  test.setTimeout(300_000);
  const image = await world.imageWithGitHub();
  for (const [path, text] of Object.entries(drawer)) {
    mkdirSync(dirname(`${world.home}/drawer/${path}`), { recursive: true });
    writeFileSync(`${world.home}/drawer/${path}`, text.replace("IMAGE", image));
  }
  world.pushToGitHub("ann/factories", "drawer", `${world.home}/drawer`);
  await world.signInToGitHub();
  await world.startOfrd();
  await page.reload();
  await addProject(page, world);
  await page.getByRole("link", { name: "Factories" }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByLabel("Repository and folder").fill("ann/factories/drawer");
  await page.getByRole("button", { name: "Add factory" }).click();
  await page.getByRole("navigation", { name: "Factory" }).getByRole("link", { name: "Quality" }).click();
  await expect(page.getByText("Has judged nothing yet.")).toBeVisible();
  const rounds = page.getByRole("region", { name: "Improvement rounds" });
  await expect(rounds.getByRole("button", { name: "Start one now" })).toBeDisabled();

  for (const [name, hidden] of [["A plain star", false], ["A star with a tail", true]] as const) {
    await page.getByRole("button", { name: "Add a test task" }).click();
    const form = page.getByRole("form", { name: "New test task" });
    await form.getByLabel("Name").fill(name);
    await form.getByLabel("Request").fill("finish: draw | | Draw a star");
    await form.getByLabel("What a good result has").fill("score: pass | all there");
    if (hidden) await form.getByLabel("Hide it from the worker that makes the change").check();
    if (hidden) await look(page, "quality-test-task");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("group", { name })).toContainText(hidden ? "Hidden" : "Visible");
  }
  await rounds.getByRole("button", { name: "Change" }).click();
  await rounds.getByLabel("Limit for the test runs of a round, in $").fill("20");
  await rounds.getByRole("button", { name: "Save" }).click();
  await expect(rounds).toContainText("At most $20 for the test runs of a round");

  await rounds.getByRole("button", { name: "Start one now" }).click();
  await expect(rounds.getByRole("button", { name: "One is working" })).toBeDisabled();
  await rounds.getByRole("link", { name: /Round 1 (Looks|Compares)/ }).click();
  await expect(page.getByText(/of 12 test runs are judged/)).toBeVisible({ timeout: 60_000 });
  type Round = { state: string; comparison?: { state: string; commit: string } };
  let round: Round | undefined;
  await expect.poll(async () => (([round] = await world.ofr<Round[]>("/factories/drawer/rounds")), round?.comparison?.state), { timeout: 200_000 }).toBe("SUCCEEDED");
  await expect(page.getByText("Waiting for you.")).toBeVisible();
  world.openPull("Draw all points", "Two stars were delivered with a point missing. This version **counts them**.", round?.comparison?.commit ?? "", "diff --git a/drawer/factory.yaml b/drawer/factory.yaml\n--- a/drawer/factory.yaml\n+++ b/drawer/factory.yaml\n@@ -17,4 +17,4 @@ blueprint:\n       prompt: |\n-        shell: echo bad\n+        shell: echo good\n");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Round 1: Draw all points" })).toBeVisible();
  await expect(page.getByText("6 of 6", { exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /A star with a tail/ })).toContainText("3 of 3");
  await expect(page.getByText("$0.25", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "What changes" })).toContainText("shell: echo good");
  await look(page, "round");
  await page.getByRole("link", { name: "All rounds" }).click();
  await expect(page.getByRole("region", { name: "Waiting for you" })).toContainText("Round 1 found a version that is as good");
  await look(page, "quality");
  await page.getByRole("link", { name: "Compare" }).click();
  await page.getByRole("button", { name: "Adopt" }).click();
  await expect(page.getByText("Adopted")).toBeVisible();
  expect(world.merged()).toContain(`https://github.com/ann/factories/pull/7 --squash --match-head-commit ${round?.comparison?.commit}`);
});

/** A factory that plans tasks for the project's list, and does them. */
const planner: Record<string, string> = {
  "factory.yaml": `schemaVersion: "0.1"
name: builders
codeForges: [github]
repositories: []
workerDefaults:
  model: stub-model
  runner: plain
blueprint:
  worker: foreman
  x-task-list: {stage: build}
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan it.
      gates:
        approval:
          prompt: Approve this plan?
          outputs: "'approved', or 'changes' with what to change"
          x-answers: [approved, changes]
          x-approves-tasks: approved
      to:
        - {stage: end, when: The tasks are on the list.}
        - {stage: build, when: Otherwise.}
    build:
      worker: builder
      prompt: Build it.
      to: end
`,
  "runners/plain.yaml": "platform:\n  os: linux\n  linux:\n    dockerImage: IMAGE\n",
  "workers/foreman/worker.md": "---\nworkerRole: foreman\n---\nYou lead.\n",
  "workers/planner/worker.md": "---\ndescription: Plans.\nworkerRole: custom\n---\nYou plan.\n",
  "workers/builder/worker.md": "---\ndescription: Builds.\nworkerRole: custom\n---\nYou build.\n",
};

test("an approved plan becomes a task list, which a person keeps", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  test.setTimeout(180_000);
  const image = await world.imageWithGitHub();
  for (const [path, text] of Object.entries(planner)) {
    mkdirSync(dirname(`${world.home}/builders/${path}`), { recursive: true });
    writeFileSync(`${world.home}/builders/${path}`, text.replace("IMAGE", image));
  }
  mkdirSync(`${world.home}/sky`);
  writeFileSync(`${world.home}/sky/small.txt`, "north\n");
  world.pushToGitHub("ann/star-atlas", ".", `${world.home}/sky`);
  execFileSync("git", ["init", "-q", world.project]);
  execFileSync("git", ["-C", world.project, "remote", "add", "origin", "https://github.com/ann/star-atlas.git"]);
  await addProject(page, world);
  await page.getByRole("link", { name: "Task list" }).click();
  await expect(page.getByRole("heading", { name: "The factory runtime is not running" })).toBeVisible();
  await world.startOfrd();
  await expect(page.getByText("Nothing is on the list yet.")).toBeVisible();
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByText("A factory does the tasks.")).toBeVisible();

  await page.getByRole("link", { name: "Factories", exact: true }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "builders" }).click();
  await expect(page.getByLabel("Folder", { exact: true })).toHaveValue(`${world.home}/builders`);
  await page.getByRole("button", { name: "Add factory" }).click();
  await expect(page.getByRole("region", { name: "How work moves" })).toBeVisible();

  await page.getByRole("link", { name: "New workstream" }).click();
  const works = "say: finish: end ¦ It is in.";
  await page
    .getByLabel("What should it do?")
    .fill(`Make it sing\nfinish: plan | | propose: Sound first, then a way to mute it. | Play a sound | ${works} | | Mute button | ${works} | 1;suggest: Tidy the menu | It has grown.;gate: approval | Two tasks`);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const ask = page.getByRole("region", { name: "Question" });
  await expect(ask).toContainText("Mute button (after 1)");
  await look(page, "task-list-approval");
  await page.getByRole("link", { name: "Inbox 1" }).click();
  const waits = page.getByRole("region", { name: "Needs you" });
  await expect(waits).toContainText("Approve this plan?");
  await expect(waits.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await waits.getByRole("link", { name: "Read" }).click();
  const limit = ask.getByLabel("Limit for the 2 tasks together, in $");
  await expect(limit).toHaveValue("20");
  await limit.fill("");
  await expect(ask.getByRole("button", { name: "Approve" })).toBeDisabled();
  await limit.fill("$8");
  await ask.getByRole("button", { name: "Approve" }).click();

  await page.getByRole("link", { name: /^Task list/ }).click();
  const order = page.getByRole("region", { name: "In order" });
  const row = (name: string) => page.getByRole("group", { name });
  await expect(row("Play a sound")).toContainText("Finished without a pull request, end its workstream to go on");
  await expect(row("Mute button")).toContainText("Waits for #2");
  await expect(page.getByRole("form", { name: "Plan" })).toContainText("$0.00 spent of $8");
  await expect(page.getByRole("region", { name: "Suggested" })).toContainText("Tidy the menu");
  await expect(page.getByRole("link", { name: "Task list 1 in progress, 1 to do, 1 suggested" })).toBeVisible();

  // A person adds one, orders them, and puts a suggestion on the list.
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("no other starts by itself")).toBeVisible();
  await page.getByRole("button", { name: "Add task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await form.getByLabel("Title").fill("Louder sounds");
  await form.getByLabel("What should be true when it is done?").fill("It can be **louder**.");
  await form.getByLabel("#3 Mute button").check();
  await look(page, "task-list-new");
  await form.getByRole("button", { name: "Add to the list" }).click();
  await expect(form).toHaveCount(0);
  await expect(row("Louder sounds")).toContainText("Waits for #3");
  await row("Tidy the menu").locator("summary").click();
  await row("Tidy the menu").getByRole("button", { name: "Put on the list" }).click();
  await expect(order.getByRole("group", { name: "Tidy the menu" })).toContainText("The list is paused");
  await row("Louder sounds").locator("summary").click();
  await row("Louder sounds").getByRole("button", { name: "Edit" }).click();
  await row("Louder sounds").getByLabel("Title").fill("Much louder sounds");
  await row("Louder sounds").getByRole("button", { name: "Save" }).click();
  await expect(row("Much louder sounds")).toBeVisible();
  const titles = () => order.getByRole("group").evaluateAll((all) => all.map((x) => x.getAttribute("aria-label")));
  const before = await titles();
  expect(before).toHaveLength(4);
  const last = before.at(-1) ?? "";
  if (!(await row(last).getByRole("button", { name: "Move up" }).isVisible())) await row(last).locator("summary").click();
  await row(last).getByRole("button", { name: "Move up" }).click();
  await expect.poll(titles).toEqual([before[0], before[1], last, before[2]]);
  await row(last).getByRole("button", { name: "Move down" }).click();
  await expect.poll(titles).toEqual(before);
  await look(page, "task-list");
  await row("Tidy the menu").locator("summary").click();
  await row("Tidy the menu").getByRole("button", { name: "Drop" }).click();
  await expect(page.getByText("1 done or dropped")).toBeVisible();
  const plan = page.getByRole("form", { name: "Plan" });
  await plan.getByLabel("Limit for all its tasks, in $").fill("12");
  await plan.getByRole("button", { name: "Save limit" }).click();
  await expect(plan).toContainText("of $12");

  // One that ends without a merged pull request waits for a person, and then the next starts.
  await row("Play a sound").locator("summary").click();
  await row("Play a sound").getByRole("link", { name: "workstream" }).click();
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("link", { name: /^Task list/ }).click();
  await expect(row("Play a sound")).toContainText("Stuck, its task ended without a pull request");
  await look(page, "task-list-stuck");
  await row("Play a sound").locator("summary").click();
  await row("Play a sound").getByRole("button", { name: "Mark as done" }).click();
  await expect(row("Mute button")).toContainText("The list is paused");
  await page.getByRole("button", { name: "Go on" }).click();
  await expect(row("Mute button")).toContainText("Finished without a pull request");
});

/** A factory with a key, a question, a pull request and a judge. */
const mapper: Record<string, string> = {
  "factory.yaml": `schemaVersion: "0.1"
name: mapper
codeForges: [github]
repositories: []
workerDefaults:
  model: stub-model
  runner: plain
blueprint:
  worker: foreman
  start:
    to: draw
  stages:
    draw:
      displayName: Draw the map
      worker: artist
      prompt: |
        env-shape: PICTURE_KEY
        env: GITHUB_TOKEN
        shell: git config --global user.name a && git config --global user.email a@b && git switch -qc south && echo south >> small.txt && git add -A && git commit -qm South && git push -q origin south && gh pr create --title "Add the southern sky" --body "The south was **missing**."
        deliver: small.txt | The sky
        say: The south is drawn.
        cost: 0.5
        gate: approval | ready
      gates:
        approval:
          prompt: Hand it over?
          outputs: "'yes' or 'no'\\nsay: The sky is whole.;finish: end | The sky is whole. |\\n"
      to: end
`,
  "runners/plain.yaml": "platform:\n  os: linux\n  linux:\n    dockerImage: IMAGE\n",
  "workers/foreman/worker.md": "---\nworkerRole: foreman\n---\nYou lead.\n",
  "workers/artist/worker.md": "---\ndescription: Draws.\nworkerRole: custom\nsecrets: [PICTURE_KEY, GITHUB_TOKEN]\n---\nYou draw.\n",
  "scorers/whole/scorer.md": "---\nname: Whole sky\ndescription: The map has both halves.\nscopeMode: task\nlabels:\n  - {value: pass, score: 1}\n  - {value: miss, score: 0}\npassingScore: 1\n---\nscore: pass | both halves are there\n",
};

test("a draft is tried on a private copy, before it is saved", async ({ page, world }) => {
  test.skip(!OFR, "needs ofrd");
  test.setTimeout(180_000);
  const image = await world.imageWithGitHub();
  for (const [path, text] of Object.entries(mapper)) {
    mkdirSync(dirname(`${world.home}/mapper/${path}`), { recursive: true });
    writeFileSync(`${world.home}/mapper/${path}`, text.replace("IMAGE", image));
  }
  mkdirSync(`${world.home}/sky`);
  writeFileSync(`${world.home}/sky/small.txt`, "north\n");
  world.pushToGitHub("ann/star-atlas", ".", `${world.home}/sky`);
  execFileSync("git", ["init", "-q", world.project]);
  execFileSync("git", ["-C", world.project, "remote", "add", "origin", "https://github.com/ann/star-atlas.git"]);
  await world.startOfrd();
  await page.reload();
  await addProject(page, world);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Add a secret" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("PICTURE_KEY");
  await page.getByRole("textbox", { name: "Value" }).fill("picture-key-1");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: "Factories", exact: true }).click();
  await page.getByRole("button", { name: "Add a factory" }).click();
  await page.getByRole("button", { name: "Folder on this computer" }).click();
  await page.getByRole("button", { name: "mapper" }).click();
  await expect(page.getByLabel("Folder", { exact: true })).toHaveValue(`${world.home}/mapper`);
  await page.getByRole("button", { name: "Add factory" }).click();
  await page.getByRole("button", { name: "Change with Claude" }).click();
  await page.getByRole("link", { name: "Try it" }).click();

  const form = page.getByRole("form", { name: "Try it" });
  await expect(form.getByRole("checkbox")).toHaveCount(1);
  await form.getByLabel("What should it do?").fill("finish: draw | | Add the southern sky");
  await form.getByLabel("Project").selectOption("star-atlas");
  await form.getByLabel("PICTURE_KEY").check();
  await form.getByLabel(/Stop and ask at/).fill("3");
  await look(page, "draft-try");
  await form.getByRole("button", { name: "Try it" }).click();

  // Its question is in the Inbox like any other, and leads back to the draft.
  await expect(page.getByText("Hand it over?")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("link", { name: /^Inbox/ }).click();
  await expect(page.getByText(/try of mapper/)).toBeVisible();
  await page.getByRole("link", { name: "Read", exact: true }).click();
  await expect(page.getByText("$0.50 of $3")).toBeVisible();
  await page.getByRole("button", { name: "Yes" }).click();
  const pulls = page.getByRole("region", { name: "What it would have done on GitHub" });
  await pulls.getByText("Add the southern sky").click();
  await expect(pulls).toContainText("in ann/star-atlas, from south to main");
  await expect(pulls).toContainText("+ south");
  await look(page, "draft-tried");
  await page.getByRole("button", { name: "End it" }).click();
  await expect(page.getByRole("region", { name: "How it was scored" })).toContainText("both halves are there", { timeout: 60_000 });
  await look(page, "draft-scored");

  // Only the ticked key was there, and nothing left the computer.
  await page.getByRole("link", { name: "Open the full run" }).click();
  await expect(page.getByText("PICTURE_KEY has 13 chars")).toBeVisible();
  await expect(page.getByText("GITHUB_TOKEN is unset")).toBeVisible();
  await page.getByRole("link", { name: "Back to the try" }).click();
  expect(execFileSync("git", ["-C", `${world.github}/ann/star-atlas.git`, "branch"], { encoding: "utf8" })).not.toContain("south");
  await page.getByRole("link", { name: "Runs", exact: true }).click();
  await expect(page.getByText("No factory has run yet.")).toBeVisible();
});

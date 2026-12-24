import { expect, test } from "vitest";
import { type Need, toRows } from "./secrets.ts";

const login = (over: Partial<Need> = {}): Need[] =>
  ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"].map((name) => ({ name, set: false, role: "harnessLogin", ...over }));
const short = (rows: ReturnType<typeof toRows>) =>
  rows.map((r) => `${r.name} ${r.for.kind === "factory" ? r.for.factory : r.for.kind === "project" ? r.for.repo : "everything"} ${r.state} [${r.usedBy}]`);

test("one row for each value, and one for each name without", () => {
  const needs = new Map<string, Need[]>([
    ["software", [...login(), { name: "GITHUB_TOKEN", set: true, source: "everyone", role: "cloneToken" }]],
    ["books", [...login(), { name: "PICTURES", set: true, source: "factory", role: "declared" }, { name: "GITHUB_TOKEN", set: true, source: "everyone" }]],
  ]);
  const kept = [
    { name: "PICTURES", factory: "books", setAt: "" },
    { name: "GITHUB_TOKEN", setAt: "" },
    { name: "GITHUB_TOKEN", project: "me/star-atlas", setAt: "" },
  ];
  const projects = [{ id: "p", name: "star-atlas", folder: "/x", repo: "Me/Star-Atlas" }];
  expect(short(toRows(kept, needs, projects))).toEqual([
    "CLAUDE_CODE_OAUTH_TOKEN everything missing [software,books]",
    "GITHUB_TOKEN everything set [software,books]",
    "GITHUB_TOKEN Me/Star-Atlas set [software,books]",
    "PICTURES books set [books]",
  ]);
});

test("one login is enough, and values from elsewhere say so", () => {
  const [first, second] = login();
  if (!first || !second) throw new Error("no logins");
  const needs = new Map<string, Need[]>([
    ["a", [first, { ...second, set: true, source: "environment" }]],
    ["b", [{ name: "X", set: false, error: "Infisical does not answer" }, { name: "Y", set: false }]],
  ]);
  expect(short(toRows([], needs, []))).toEqual(["ANTHROPIC_API_KEY everything environment [a]", "X everything unreadable [b]", "Y b missing [b]"]);
});

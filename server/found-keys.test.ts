import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FoundKeys, shellEnv } from "./found-keys.ts";

const settings = join(mkdtempSync(join(tmpdir(), "keys-")), "web-settings.json");
writeFileSync(settings, JSON.stringify({ factory_secrets: ["PICTURES", "PICTURES@project:ann/sky", "OTHER"] }));
const calls: string[][] = [];
const keys = new FoundKeys({
  settings,
  shell: async () => ({ ANTHROPIC_API_KEY: "sk-1", EMPTY: " " }),
  run: async (program, args) => {
    calls.push([program, ...args]);
    return program === "gh" ? { code: 0, out: "gho_1\n", err: "" } : { code: 0, out: "from the keychain", err: "" };
  },
});

test("names are found with their places, without a value and without opening the keychain", async () => {
  const found = await keys.find(["ANTHROPIC_API_KEY", "EMPTY", "PICTURES", "GITHUB_TOKEN", "NOWHERE"]);
  expect(found).toEqual([
    { name: "ANTHROPIC_API_KEY", from: "shell" },
    { name: "PICTURES", from: "superqode" },
    { name: "PICTURES", from: "superqode", place: "project:ann/sky" },
    { name: "GITHUB_TOKEN", from: "gh" },
  ]);
  expect(calls).toEqual([["gh", "auth", "token"]]);
  await keys.find(["PICTURES"]);
  expect(calls).toHaveLength(1);
});

test("a value is read from where it was found", async () => {
  expect(await keys.read({ name: "GITHUB_TOKEN", from: "gh" })).toBe("gho_1");
  expect(await keys.read({ name: "PICTURES", from: "superqode", place: "project:ann/sky" })).toBe("from the keychain");
  expect(calls.at(-1)?.at(-1)).toBe("factory:PICTURES@project:ann/sky");
  await expect(keys.read({ name: "GONE", from: "shell" })).rejects.toThrow("not there any more");
});

test("a new terminal's environment is read, whatever its files print or start", async () => {
  const shell = join(mkdtempSync(join(tmpdir(), "shell-")), "shell");
  writeFileSync(shell, "#!/bin/bash\necho 'Welcome = back'\nsleep 60 &\nexport PICTURES='a=b\nc'\nexec /bin/bash --norc --noprofile -c \"$2\"\n");
  chmodSync(shell, 0o755);
  const env = await shellEnv(shell);
  expect(env.PICTURES).toBe("a=b\nc");
  expect(Object.keys(env).join()).not.toContain("Welcome");
  expect(await shellEnv("/does/not/exist")).toEqual({});
});

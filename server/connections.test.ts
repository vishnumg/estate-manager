import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Connections } from "./connections.ts";
import type { Ofr } from "./ofr.ts";
import { changeEnv, namesIn, withSettings, withTable } from "./ofrd-files.ts";
import { Runtime } from "./runtime.ts";

test("a table comes and goes, and the rest stays as written", () => {
  const file = '# mine\nruns_at_once = 2\n\n[forges.github]\nurl = "https://x" # own\n';
  const on = withTable(file, "langfuse", { url: "https://l" });
  expect(on).toEqual({ fits: true, after: `${file}\n[langfuse]\nurl = "https://l"\n` });
  const changed = withTable(on.after, "langfuse", { url: 'https://"m"' });
  expect(changed).toEqual({ fits: true, after: `${file}\n[langfuse]\nurl = "https://\\"m\\""\n` });
  expect(withTable(changed.after, "langfuse", null)).toEqual({ fits: true, after: file });
  expect(withTable("", "secrets.infisical", { a: "b" })).toEqual({ fits: true, after: '[secrets.infisical]\na = "b"\n' });
  // Written in a way that lines cannot change, so it is left to the person.
  expect(withTable('langfuse = { url = "https://l" }\n', "langfuse", null).fits).toBe(false);
});

test("settings before the tables", () => {
  const on = withSettings("[langfuse]\na = 1\n", { ingress_url: "https://h" });
  expect(on).toEqual({ fits: true, after: 'ingress_url = "https://h"\n[langfuse]\na = 1\n' });
  expect(withSettings(on.after, { ingress_url: null })).toEqual({ fits: true, after: "[langfuse]\na = 1\n" });
});

test("the environment file keeps its other lines", () => {
  const env = "# Secrets\nA='1'\nexport B='2'\n";
  expect(changeEnv(env, { B: "3" })).toBe("# Secrets\nA='1'\nB='3'\n");
  expect(changeEnv("", { B: "3" })).toBe("B='3'\n");
  expect(namesIn(env)).toEqual(["A", "B"]);
  expect(() => changeEnv(env, { B: "it's" })).toThrow("has a quote");
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "connections-"));
  const [config, env] = [join(dir, "ofrd.toml"), join(dir, "ofrd.env")];
  writeFileSync(env, "# Secrets\n");
  const ofr = {
    get: async (path: string) =>
      path === "/linear"
        ? {
            secrets: [
              { name: "LINEAR_CLIENT_ID", set: true },
              { name: "LINEAR_WEBHOOK_SECRET", set: false },
            ],
            lastEventAt: "2026-01-01T00:00:00Z",
            listeners: [{ factory: "maps", automation: "b", event: "issue_labeled", labels: ["maps"] }],
          }
        : path === "/slack" ? { secrets: [{ name: "SLACK_BOT_TOKEN", set: false }], listeners: [{ factory: "maps", automation: "a", event: "app_mention" }] } : { ingressLocalOnly: false },
  } as unknown as Ofr;
  const run = async (program: string) =>
    program === "systemctl"
      ? { code: 0, err: "", out: `LoadState=loaded\nExecStart={ path=x ; argv[]=/opt/ofrd --config ${config} ; }\nEnvironmentFiles=${env} (ignore_errors=yes)\n` }
      : { code: 0, err: "", out: program === "gh" ? "ann\n" : "" };
  const connections = new Connections(ofr, new Runtime(ofr, { run }), run);
  return { config: () => readFileSync(config, "utf8"), env: () => readFileSync(env, "utf8"), envFile: env, connections };
}

test("turns services on and off, with their keys in ofrd's own file", async () => {
  const { connections, config, env, envFile } = world();
  expect(await connections.view()).toEqual({
    canChange: true,
    github: "ann",
    slack: { missing: ["SLACK_BOT_TOKEN"], listeners: [{ factory: "maps", channels: [] }] },
    linear: { missing: ["LINEAR_WEBHOOK_SECRET"], eventAt: "2026-01-01T00:00:00Z", listeners: [{ factory: "maps", labels: ["maps"] }] },
    isAddressInUse: false,
    listens: "http://127.0.0.1:8088",
  });
  const infisical = { url: "", projectId: "p1", environment: "prod", path: "/{factory}" };
  await expect(connections.setInfisical({ ...infisical, clientId: "id" })).rejects.toThrow("Fill in the keys too");
  await connections.setInfisical({ ...infisical, clientId: "id", clientSecret: "s3cret" });
  await connections.setLangfuse({ url: "https://l", projectId: "p2", secretKey: "sk" });
  await connections.setAddress("https://hooks.example.com/", []);
  expect(env()).toBe("# Secrets\nINFISICAL_UNIVERSAL_AUTH_CLIENT_ID='id'\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET='s3cret'\nLANGFUSE_SECRET_KEY='sk'\n");
  expect(statSync(envFile).mode & 0o777).toBe(0o600);
  expect(config()).not.toContain("s3cret");
  const view = await connections.view();
  expect(view).toMatchObject({ infisical, langfuse: { url: "https://l", projectId: "p2" }, address: "https://hooks.example.com", isAddressInUse: false });
  expect(JSON.stringify(view)).not.toContain("s3cret");

  // The keys are there already, so a change does not need them again.
  await connections.setInfisical({ ...infisical, environment: "dev" });
  expect((await connections.view()).infisical?.environment).toBe("dev");
  await connections.setInfisical(null);
  await connections.setLangfuse(null);
  await connections.setAddress(null, []);
  expect(config().trim()).toBe("");
});

test("a runtime from before Linear", async () => {
  const ofr = {
    get: async (path: string) => {
      if (path === "/linear") throw new Error("not found");
      return path === "/slack" ? { secrets: [], listeners: [] } : { ingressLocalOnly: false };
    },
  } as unknown as Ofr;
  const run = async () => ({ code: 1, err: "", out: "" });
  const view = await new Connections(ofr, new Runtime(ofr, { run }), run).view();
  expect(view.slack).toBeDefined();
  expect(view.linear).toBeUndefined();
});

test("the address for events is not the app's own", async () => {
  const { connections } = world();
  await expect(connections.setAddress("https://app.example.com", ["app.example.com"])).rejects.toThrow("opens the app itself");
  for (const bad of ["hooks.example.com", "http://hooks.example.com", "https://hooks.example.com/x"]) await expect(connections.setAddress(bad, [])).rejects.toThrow("Give the address alone");
});

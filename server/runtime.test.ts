import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { Ofr } from "./ofr.ts";
import { readDefaults, Runtime, writeDefaults } from "./runtime.ts";

const usual = readDefaults("");

test("changes one setting and leaves the rest of the file alone", () => {
  const file = `# mine
socket = "/run/x.sock"
runs_at_once = 2 # a small computer

[langfuse]
url = "https://langfuse.example"
`;
  expect(readDefaults(file)).toEqual({ ...usual, runsAtOnce: 2 });
  expect(writeDefaults(file, { ...usual, runsAtOnce: 5, sleepMinutes: 10 })).toBe(`# mine
socket = "/run/x.sock"
runs_at_once = 5 # a small computer
conversation_sleep_minutes = 10

[langfuse]
url = "https://langfuse.example"
`);
  expect(writeDefaults(file, readDefaults(file))).toBe(file);
});

test.each(["", "default_shape = { vcpus = 1, memory_gb = 2 }\n", "a = 1\n[default_shape]\nvcpus = 1\nmemory_gb = 2\n\n[secrets]\nb = 1\n", "[default_shape]\nvcpus = 1\nmemory_gb = 2\n"])(
  "sets the size of a run in %j",
  (file) => {
    const wanted = { ...usual, vcpus: 4, memoryGb: 8, freeDiskGb: 0 };
    expect(readDefaults(writeDefaults(file, wanted))).toEqual(wanted);
  },
);

function world(check: { code: number; err: string } = { code: 0, err: "" }) {
  const config = join(mkdtempSync(join(tmpdir(), "runtime-")), "ofrd.toml");
  writeFileSync(config, "min_free_disk_gb = 1\n");
  const calls: string[] = [];
  const ofr = {
    get: async (path: string) =>
      path === "/version"
        ? { version: "0.9.0", specVersion: "0.1" }
        : [
            { id: "a", task: "t1", run: "r1", running: false, sizeBytes: 5 },
            { id: "b", task: "t1", run: "r2", running: true, sizeBytes: 7 },
            { id: "c", task: "t2", run: "r3", running: false },
          ],
  } as unknown as Ofr;
  const run = async (program: string, args: string[]) => {
    calls.push([program, ...args].join(" "));
    if (program === "/opt/ofrd") return { ...check, out: "" };
    return { code: 0, err: "", out: `LoadState=loaded\nUnitFileState=enabled\nExecStart={ path=/opt/ofrd ; argv[]=/opt/ofrd --config ${config} ; ignore_errors=no }\n` };
  };
  return { config, calls, runtime: new Runtime(ofr, { run }) };
}

test("shows the service, and the containers of each workstream together", async () => {
  expect(await world().runtime.view()).toEqual({
    version: "0.9.0",
    spec: "0.1",
    isService: true,
    startsItself: true,
    containers: [
      { work: "t1", count: 2, isAwake: true, bytes: 12 },
      { work: "t2", count: 1, isAwake: false },
    ],
    defaults: { ...usual, freeDiskGb: 1 },
  });
});

test("the runtime itself looks at new settings before they are written", async () => {
  const good = world();
  await good.runtime.setDefaults({ ...usual, runsAtOnce: 1 });
  expect(readDefaults(readFileSync(good.config, "utf8"))).toEqual({ ...usual, runsAtOnce: 1 });
  expect(good.calls.at(-1)).toMatch(/^\/opt\/ofrd check-config --config /);

  const old = world({ code: 2, err: "error: unknown field `runs_at_once`, expected one of" });
  await expect(old.runtime.setDefaults({ ...usual, runsAtOnce: 1 })).rejects.toThrow("does not know runs_at_once yet");
  expect(readFileSync(old.config, "utf8")).toBe("min_free_disk_gb = 1\n");
});

test("without a service nothing is guessed", async () => {
  const ofr = { get: () => Promise.reject(new Error("down")) } as unknown as Ofr;
  const runtime = new Runtime(ofr, { run: async () => ({ code: 127, out: "", err: "" }) });
  expect(await runtime.view()).toEqual({ isService: false, startsItself: false, containers: null, defaults: null });
  await expect(runtime.restart()).rejects.toThrow("is not a service here");
  await expect(runtime.setDefaults(usual)).rejects.toThrow("does not know its settings file");
});

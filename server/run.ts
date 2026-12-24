import { execFile } from "node:child_process";

export type Ran = { code: number; out: string; err: string };

/** Run a program, without a shell. A program that is not installed gives code 127. */
export function run(program: string, args: string[], cwd?: string, timeout = 20_000, env: NodeJS.ProcessEnv = process.env): Promise<Ran> {
  return new Promise((done) => {
    execFile(
      program,
      args,
      // Never wait for a password that nobody can type.
      { cwd, timeout, maxBuffer: 1 << 24, env: { ...env, GIT_TERMINAL_PROMPT: "0" } },
      (error, out, err) => {
        const code = !error ? 0 : typeof error.code === "number" ? error.code : error.code === "ENOENT" ? 127 : 1;
        done({ code, out, err });
      },
    );
  });
}

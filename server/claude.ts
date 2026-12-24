import { accessSync, constants, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

function runs(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Claude Code as installed on this computer: on PATH, in its own place, or under nvm. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const nvm = join(env.NVM_DIR ?? join(home, ".nvm"), "versions", "node");
  let versions: string[] = [];
  try {
    versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    // No nvm.
  }
  return (
    [
      ...(env.PATH ?? "").split(delimiter).filter(Boolean),
      join(home, ".local", "bin"),
      join(home, ".claude", "local"),
      ...versions.map((v) => join(nvm, v, "bin")),
    ]
      .map((dir) => join(dir, "claude"))
      .find(runs) ?? null
  );
}

/**
 * The environment for Claude Code. When the app itself was started from a Claude Code
 * session, that session's variables would make a thread believe it is part of it.
 */
export function claudeEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  if (!env.CLAUDECODE) return { ...env };
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/.test(name) || name === "CLAUDE_CONFIG_DIR"),
  );
}

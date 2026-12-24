import type { SetupCheck } from "../shared/types.ts";
import { claudeEnv, findClaude } from "./claude.ts";
import { run } from "./run.ts";

/** What this computer needs before work can start, checked now. */
export async function checkSetup(ofrIsUp: boolean): Promise<SetupCheck[]> {
  const claude = findClaude();
  const [docker, gh, signedIn] = await Promise.all([
    run("docker", ["info", "--format", "{{.ServerVersion}}"]),
    run("gh", ["auth", "status", "--active"]),
    claude ? signedInTo(claude) : false,
  ]);
  return [
    {
      id: "docker",
      ok: docker.code === 0,
      text:
        docker.code === 0
          ? "Running. Each run gets its own container."
          : docker.code === 127
            ? "Not installed. Factories need it, threads do not."
            : /permission denied/i.test(docker.err)
              ? "Your user may not use it yet. Sign out and in again after this command."
              : "Installed, but not running.",
      ...(docker.code !== 0 && {
        command:
          docker.code === 127
            ? "curl -fsSL https://get.docker.com | sh"
            : /permission denied/i.test(docker.err)
              ? "sudo usermod -aG docker $USER"
              : "sudo systemctl enable --now docker",
      }),
    },
    {
      id: "ofr",
      ok: ofrIsUp,
      text: ofrIsUp ? "Running in the background." : "Not running. Factories need it, threads do not.",
      ...(!ofrIsUp && { command: "ofrd-service start" }),
    },
    {
      id: "claude",
      ok: signedIn,
      text: !claude ? "Not installed." : signedIn ? "Signed in for threads." : "Installed, but not signed in.",
      ...(!signedIn && { command: claude ? "claude auth login" : "curl -fsSL https://claude.ai/install.sh | bash" }),
    },
    {
      id: "github",
      ok: gh.code === 0,
      text:
        gh.code === 0
          ? "Connected."
          : gh.code === 127
            ? "Needs the GitHub command line tool, gh, to create and clone projects."
            : "Needed to create and clone projects.",
      ...(gh.code !== 0 && { command: gh.code === 127 ? "sudo apt install gh" : "gh auth login" }),
    },
  ];
}

async function signedInTo(claude: string): Promise<boolean> {
  const env = claudeEnv();
  const status = await run(claude, ["auth", "status"], undefined, 20_000, env);
  try {
    return JSON.parse(status.out).loggedIn === true;
  } catch {
    return status.code === 0;
  }
}

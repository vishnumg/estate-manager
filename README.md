# Estate Manager

Projects, Claude Code threads and factory workstreams in one web app, on your own computer.

- A **project** is one repository and its folder on this computer.
- A **thread** is one normal Claude Code session in that folder, with your own sign-in, settings and skills.
- A **workstream** is one run of a factory for the project. [Open Factory Runtime](https://github.com/vishnumg/open-factory-runtime) (ofr) does the work in containers, and the app shows its stages, questions and results.
- A project's **task list** holds what is to do in its repository, in order. Its factory does one task after another, each once the one before is merged.
- The **Inbox** collects every question from every project, and **Runs** lists all factory work.
- A **factory** is a folder with [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) files. Say what a new one should do and Claude drafts it. You change the draft in words, in forms or in its files, ofr checks it, and saving puts it in a folder or opens a pull request. Before that, Try it does one task with the draft: on a private copy of a project, with only the keys you tick, and with the pull requests shown instead of opened.

## Install

You need Node.js 22.18 or later and [Claude Code](https://claude.com/claude-code). Factories also need Docker, and Rust to build ofr.

```sh
./install.sh                 # the app and ofr
./install.sh --without-ofr   # only the app, which is enough for threads
estate-manager               # opens it in your browser, signed in
```

Run `./install.sh` again after a `git pull` to update both.

| Command | What it does |
| --- | --- |
| `estate-manager` | Open the app |
| `estate-manager link` | Print the address that signs in another browser on this computer |
| `estate-manager start`, `stop`, `restart`, `status`, `logs` | Control the service |
| `estate-manager run` | Run it in the terminal, without systemd |
| `estate-manager uninstall` | Remove the service and the command, and keep the data |

Factories use Claude with a token of their own. Make one with `claude setup-token` and set it as `CLAUDE_CODE_OAUTH_TOKEN` in Settings, or when the first workstream asks for it. Do the same with `GITHUB_TOKEN` for factories that work on GitHub. When a missing key is on this computer already, the app offers it: from what your terminal sets, from SuperQode Web's entries in the system's keychain, and from the sign-in of `gh`. It copies one only when you press Use it.

## On your phone

Settings, Phone and alerts, opens the app to your other devices. There are two ways, and both are off until you turn them on.

- **Tailscale**: only devices in your own Tailscale network can reach the app. Install Tailscale on the computer and the phone, then press Turn on.
- **Cloudflare**: an address of your own that works without Tailscale on the phone. You need a Cloudflare tunnel that leads the address to `http://127.0.0.1:8790`, and a Cloudflare Access application in front of it. The app refuses an address where Access does not ask who one is, and checks Access's signature and the email on every request.

Either way a new device also has to be signed in: press Add a device and scan the code with its camera. A code works once, for ten minutes. Signing a device out works at once.

The phone can show alerts while the app is closed. On an iPhone or iPad, add the app to the home screen first and open it from there. Alerts are encrypted for the device and travel through its maker's service.

## Task lists

A factory that keeps a task list, such as [software](https://github.com/vishnumg/open-industries/tree/main/software), splits a large plan into tasks. When you approve the plan, you set what they may spend together, and they go on the project's task list. ofr then starts them by itself, one at a time, and a task is done when its pull request is merged. A task that asks you something holds up only the tasks that wait for it.

On the list you can add tasks, change their order, set what each waits for, pause it, and start a stuck one again. What a factory finds on the way comes as a suggestion, and starts only when you put it on the list. A project needs a repository on GitHub for this.

## Factories that improve themselves

A factory with an improve stage can run improvement rounds. A round looks at recent work, makes one change, runs the old and the new version on your test tasks, and opens a pull request. The factory's Quality tab has the test tasks, the limit of a round and every round with its results. Nothing changes until you press Adopt, which merges the pull request with `gh`.

Test tasks stay on this computer, never in the factory. Hide some of them: the worker that makes the change never sees those, so passing them means more.

## Settings of the factory runtime

Settings, Runtime shows whether ofr runs, its log and its containers, and sets how many runs work at once, their size and their waiting times. Settings, Connections sets up Slack, Linear, a public address for events, Infisical and Langfuse. Both change ofr's own files, `~/.config/ofr/ofrd.toml` and `ofrd.env`, keep what you wrote there, and let ofr check the result first. New settings work after a restart, which has a button too.

## Where things are

- `~/.local/share/estate-manager` holds the list of projects and threads, drafts of factories, the key that signs a browser in, and the devices that are signed in.
- Conversations are in Claude Code's own files. Every thread can be continued there with `claude --resume`.
- Tasks, runs and secrets belong to ofr.
- New projects are made in `~/projects`, or in the folder that `ESTATE_MANAGER_PROJECTS` names.

The app only listens on this computer and only lets in a browser that has the key or a device that you signed in, because it can run commands.

## Work on it

```sh
pnpm install
pnpm build && pnpm start
pnpm check && pnpm test
pnpm e2e        # OFR_BIN=<folder with ofrd and stub-claude> adds the workstream test, CHROME=<path> uses your own browser
```

`server/` is one Node process that runs TypeScript directly, `web/` is the page, and `shared/types.ts` is what they say to each other. The tests use the real `claude` with a stand-in for the model, so they cost nothing.

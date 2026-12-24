# Estate Manager

Projects, Claude Code threads and factory workstreams in one web app, on your own computer.

- A **project** is one repository and its folder on this computer.
- A **thread** is one normal Claude Code session in that folder, with your own sign-in, settings and skills.
- A **workstream** is one run of a factory for the project. [Open Factory Runtime](https://github.com/vishnumg/open-factory-runtime) (ofr) does the work in containers, and the app shows its stages, questions and results.
- The **Inbox** collects every question from every project, and **Runs** lists all factory work.
- A **factory** is a folder with [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) files. Say what a new one should do and Claude drafts it. You change the draft in words, in forms or in its files, ofr checks it, and saving puts it in a folder or opens a pull request.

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

Factories use Claude with a token of their own. Make one with `claude setup-token` and set it as `CLAUDE_CODE_OAUTH_TOKEN` in Settings, or when the first workstream asks for it. Do the same with `GITHUB_TOKEN` for factories that work on GitHub.

## Where things are

- `~/.local/share/estate-manager` holds the list of projects and threads, drafts of factories, and the key that signs a browser in.
- Conversations are in Claude Code's own files. Every thread can be continued there with `claude --resume`.
- Tasks, runs and secrets belong to ofr.
- New projects are made in `~/projects`, or in the folder that `ESTATE_MANAGER_PROJECTS` names.

The app only listens on this computer and only lets in a browser that has the key, because it can run commands.

## Work on it

```sh
pnpm install
pnpm build && pnpm start
pnpm check && pnpm test
pnpm e2e        # OFR_BIN=<folder with ofrd and stub-claude> adds the workstream test, CHROME=<path> uses your own browser
```

`server/` is one Node process that runs TypeScript directly, `web/` is the page, and `shared/types.ts` is what they say to each other. The tests use the real `claude` with a stand-in for the model, so they cost nothing.

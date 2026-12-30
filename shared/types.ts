/** What the server and the page both name. */

export type Project = {
  id: string;
  name: string;
  folder: string;
  /** owner/name on GitHub, or null for a folder without such a remote. */
  repo: string | null;
  /** The folder is no longer there. */
  missing?: boolean;
};

export type Mode = "default" | "acceptEdits" | "plan";
export type ThreadState = "working" | "asks" | "done" | "stopped" | "failed";

export type Thread = {
  /** Also the id of the Claude Code session. */
  id: string;
  /** Empty for the conversation about a draft. */
  project: string;
  /** The draft of a factory that it is about. */
  draft?: string;
  title: string;
  mode: Mode;
  /** Empty for Claude Code's own default. */
  model: string;
  state: ThreadState;
  /** What it waits for, in a few words. */
  waits?: string;
  /** The question itself. A command is shown in full by `waits`, so it can be allowed from a list. */
  ask?: { id: string; kind: "command" | "other" };
  updatedAt: string;
};

export type DiffLine = { sign: "+" | "-"; text: string };

export type FeedItem =
  | { id: string; kind: "me"; text: string }
  | { id: string; kind: "text"; text: string }
  | { id: string; kind: "note" | "error"; text: string }
  | {
      id: string;
      kind: "tool";
      name: string;
      target: string;
      diff?: DiffLine[];
      output?: string;
      state: "working" | "done" | "failed";
    };

export type Question = {
  question: string;
  options: { label: string; description: string }[];
  many: boolean;
};

/** Something a thread waits for. */
export type ThreadAsk =
  | { id: string; kind: "tool"; title: string; detail: string; always: boolean }
  | { id: string; kind: "plan"; plan: string }
  | { id: string; kind: "questions"; questions: Question[] };

export type ThreadAnswer = {
  allow: boolean;
  always?: boolean;
  /** Answers to questions, by the question's text. */
  answers?: Record<string, string>;
  message?: string;
};

export type ThreadDetail = { thread: Thread; feed: FeedItem[]; asks: ThreadAsk[] };

export type WorkState = "working" | "asks" | "interrupted" | "done" | "failed" | "stopped";

/** A question of a workstream. Without choices, the answer is free text. */
export type WorkAsk = {
  id: string;
  kind: "gate" | "decision" | "retry" | "limit";
  stage: string;
  prompt: string;
  note?: string;
  hint?: string;
  choices: string[];
  openedAt: string;
  limit?: SpendingLimit;
  /** Tasks that go on the project's list with the answer `approve`, and what they may spend together. */
  proposal?: { tasks: number; approve: string; limitUsd?: number };
};

export type ListedStatus = "suggested" | "todo" | "working" | "stuck" | "done" | "dropped";

/** One task on a project's list. */
export type ListedTask = {
  /** Its number in the project, which never changes. */
  number: number;
  title: string;
  /** What has to be true when it is done. */
  text: string;
  status: ListedStatus;
  factory: string;
  /** The tasks that have to be over first. */
  waitsFor: number[];
  plan?: string;
  /** The person who added it. */
  addedBy?: string;
  /** The workstreams that worked on it, the latest last. */
  work: string[];
  pullRequests: string[];
  spentUsd?: number;
  /** Why it does not start yet, is stuck, or was done without a pull request. */
  reason?: string;
  addedAt: string;
  finishedAt?: string;
};
/** A plan that was approved. Its tasks share a limit. */
export type ListedPlan = { id: string; /** The workstream that made it. */ work: string; text: string; limitUsd?: number; spentUsd: number };
/** What is to do in a project, in order. */
export type TaskList = { paused: boolean; tasks: ListedTask[]; plans: ListedPlan[] };
/** A list in short. */
export type ListCount = { project: string; paused: boolean; suggested: number; todo: number; working: number; stuck: number; done: number; changedAt: string };
export type TaskListChange = {
  title?: string;
  text?: string;
  status?: "todo" | "done" | "dropped";
  waitsFor?: number[];
  /** Moves it before this one, or with null to the end. */
  before?: number | null;
};

/** A limit that was reached: of this workstream, or of its factory for the month. */
export type SpendingLimit = { on: "task" | "month"; limitUsd: number; spentUsd: number };

export type Workstream = {
  id: string;
  project: string | null;
  /** The draft that it tries. */
  draft?: string;
  factory: string;
  title: string;
  prompt: string;
  state: WorkState;
  /** The stage it is in, or why it ended. */
  about: string;
  /** Why it waits, when too many runs work already. */
  queued?: string;
  spentUsd: number;
  /** Where it stops and asks. */
  limitUsd?: number;
  createdAt: string;
  finishedAt?: string;
  /** When it last asked, delivered or ended, or else when it started. */
  updatedAt: string;
  asks: WorkAsk[];
  source: "You" | "Schedule" | "GitHub" | "Slack" | "Linear" | "Automation";
  /** Started by a schedule, GitHub, Slack or Linear, and which. */
  startedBy?: string;
  /** The factory's automation that started it. */
  automation?: string;
};

export type StageState = "done" | "now" | "waits" | "later" | "cut";

export type WorkRun = {
  id: string;
  worker: string;
  stage?: string;
  state: "working" | "queued" | "waits" | "interrupted" | "done" | "failed" | "stopped";
  reason?: string;
  spentUsd: number;
  startedAt: string;
  finishedAt?: string;
};

export type WorkItem =
  | { id: string; kind: "me"; text: string }
  | { id: string; kind: "foreman"; text: string }
  | { id: string; kind: "note"; text: string }
  | {
      id: string;
      kind: "stage";
      stage: string;
      run: string | null;
      state: StageState;
      startedAt: string;
      finishedAt?: string;
      outputs?: string;
      /** The last steps, while it works. */
      latest: FeedItem[];
    };

export type WorkstreamDetail = {
  workstream: Workstream;
  stages: { name: string; state: StageState }[];
  items: WorkItem[];
  runs: WorkRun[];
  /** What agents handed over, the newest version of each. */
  delivered: Delivered[];
  /** Other pull requests, named in what the agents say. */
  links: string[];
  /** Only of a try, which cannot reach GitHub. */
  tried?: { scores: TryScore[]; pulls: PretendPull[] };
};
export type TryScore = { scorer: string; state: "working" | "done" | "failed"; label: string; passed?: boolean; why: string };
/** A pull request that a try would have opened. */
export type PretendPull = { repo: string; number: number; title: string; body: string; state: "open" | "merged" | "closed"; branch: string; base: string; diff: DiffFile[] };

/** A file or a link that an agent handed over. */
export type Delivered = {
  id: string;
  title: string;
  /** How many times it was delivered. */
  versions: number;
  file?: { name: string; size: number; /** How a browser may show it. Others can only be downloaded. */ shows?: "picture" | "document" };
  url?: string;
};

export type RunDetail = { workstream: Workstream; run: WorkRun; model?: string; feed: FeedItem[] };

export type Factory = {
  name: string;
  path: string;
  description: string;
  workers: number;
  /** Where on GitHub it is from. Its files are only a copy then. */
  github?: {
    repo: string;
    folder: string;
    branch: string;
    /** A version that is not in use yet. */
    newCommit?: string;
    /** Why the last check or update did not work. */
    problem?: { text: string; /** It is GitHub that did not answer, not a version that is wrong. */ unread: boolean };
  };
};

/** One factory, as its files describe it. */
export type FactoryPage = {
  factory: Factory;
  /** Its Git commit, when its files are exactly as committed. */
  commit?: string;
  /** In the order work reaches them. Those that only an automation starts come last. */
  stages: FactoryStage[];
  workers: { name: string; harness: string; model: string; skills: string[]; runsIn: string; stages: string[] }[];
  /** What judges the finished work. */
  scorers: { name: string; model: string }[];
  repos: string[];
  secrets: { name: string; state: "set" | "missing" | "unreadable" }[];
  network: { reach: "any" | "listed" | "except"; hosts: string[] };
  spending?: FactorySpending;
  /** Whether new versions from GitHub are used by themselves. */
  updates: boolean;
};
export type FactoryStage = {
  id: string;
  name: string;
  worker: string;
  /** What it asks a person, if it can. */
  asks: string[];
  next: { to: string; when?: string }[];
  /** Not on the way of ordinary work. */
  apart: boolean;
};
export type FactoryFile = { path: string; size: number };
/** `base` names the version that was read. A save on top of another version is refused. */
export type FactoryFileText = { path: string; text: string; base: string };
/** Something that starts a factory without a person. */
export type Automation = {
  name: string;
  title: string;
  on: boolean;
  /** Stopped here, while its file still says that it is on. */
  paused: boolean;
  /** The stage or worker it starts with, when it is not the usual start. */
  target?: string;
  triggers: { provider: string; event: string; cron?: string; next?: string; url?: string }[];
};
/** An event that reached this computer. */
export type Arrival = { id: string; at: string; from: string; event: string; result: string; started: string[] };
/** Starts of one schedule that did not happen, because the computer was off. */
export type Missed = { id: string; factory: string; automation: string; title: string; /** The last of them. */ dueAt: string; count: number };
export type StartsView = { automations: Automation[]; arrivals: Arrival[] };

export type AppState = {
  projects: Project[];
  threads: Thread[];
  workstreams: Workstream[];
  /** Tries of drafts. They are apart from work. */
  tries: Workstream[];
  factories: Factory[];
  drafts: Draft[];
  missed: Missed[];
  /** The task lists that have anything on them. */
  lists: ListCount[];
  /** When the Inbox was last left (`all`), and when each thread and workstream was last looked at. */
  seen: Record<string, string>;
  /** What is worth an alert. */
  alerts: AlertKinds;
  /** Whether the factory runtime answers. */
  ofr: "up" | "down";
};

export type AlertKinds = {
  asks: boolean;
  delivered: boolean;
  problem: boolean;
  /** A thread that finished its turn. */
  turn: boolean;
};
/** A way to open the app from elsewhere. */
export type Way = "tailscale" | "cloudflare";
export type Device = {
  id: string;
  name: string;
  way: Way;
  seenAt: string;
  /** Gets alerts, also while the app is closed. */
  alerts: boolean;
  /** The one that asks. */
  here: boolean;
};
export type RemoteView = {
  /** Whether this page is open on the computer itself. Only there can ways and devices be added. */
  local: boolean;
  tailscale?: { address: string };
  cloudflare?: { address: string; emails: string[] };
  devices: Device[];
  /** For the browser that wants alerts. */
  pushKey: string;
  /** Where the app listens on this computer, for a tunnel. */
  listens: string;
};
/** Why a way could not be opened, and what to do about it. */
export type Trouble = { error: string; command?: string; link?: string };

/** A secret that a factory lacks. Any one of the names is enough. */
export type SecretNeed = {
  names: string[];
  login: boolean;
  /** Where its value belongs. */
  for: SecretFor;
  /** Without it, the workstream cannot start. */
  required: boolean;
  /** Clones repositories, so every factory uses the same one. */
  clones: boolean;
  workers: string[];
  error?: string;
};
export type SecretFor = { kind: "everything" } | { kind: "factory"; factory: string } | { kind: "project"; repo: string };
/** A secret's name and place. Its value never leaves ofrd. */
export type SecretRow = {
  name: string;
  for: SecretFor;
  usedBy: string[];
  /** Set in the app, found elsewhere by ofrd, or not there. */
  state: "set" | "environment" | "infisical" | "missing" | "unreadable";
  error?: string;
};
/** A value that this computer has already. `place` is SuperQode Web's own word for the project or factory it was kept for. */
export type FoundKey = { name: string; from: "shell" | "superqode" | "gh"; place?: string };
export type SecretsView = { rows: SecretRow[] };
export type FactoryCheck = { ready: boolean; missing: SecretNeed[]; /** What one workstream may spend; null without a limit. */ taskLimitUsd?: number | null };
/** What a factory may spend before it asks. Null is no limit. */
export type Limits = { taskLimitUsd: number | null; monthLimitUsd: number | null };
export type FactorySpending = Limits & { factory: string; monthSpentUsd: number };
export type WorkAnswer = { choice?: string; text?: string; /** With "raise", or for the tasks of a plan. */ limitUsd?: number };

export type SetupCheck = {
  id: "docker" | "ofr" | "claude" | "github";
  ok: boolean;
  text: string;
  /** A command that fixes it, to copy. */
  command?: string;
};

export type NewProject =
  | { kind: "github"; repo: string }
  | { kind: "new"; name: string; isPublic: boolean; about: string }
  | { kind: "folder"; folder: string };

export type Folder = { path: string; parent: string | null; folders: { name: string; path: string; git: boolean }[] };

export type Model = { value: string; name: string; about: string };

export type AppEvent =
  | { type: "state"; state: AppState }
  | { type: "item"; thread: string; item: FeedItem }
  | { type: "asks"; thread: string; asks: ThreadAsk[] }
  | { type: "workstream"; id: string };

/** Where a draft is saved: a folder of a repository on GitHub, or a folder on this computer. */
export type DraftHome = { kind: "github"; repo: string; folder: string } | { kind: "folder"; folder: string };
/** A factory that is being made or changed. Nothing of it runs. */
export type Draft = {
  id: string;
  name: string;
  home: DraftHome;
  /** The conversation about it, once there is one. */
  thread?: string;
  /** Started from the factory at its home, to change it. */
  changes: boolean;
  createdAt: string;
  saved?: { at: string; /** The pull request, or the page to open one. */ url?: string; opened?: boolean };
};
export type NewDraft = {
  name: string;
  about: string;
  /** The factory whose files it starts with. Without one, it starts with a small working factory. */
  copy?: string;
  home: DraftHome;
};
export type Fault = { severity: "error" | "warning"; text: string; file?: string; line?: number; help?: string };
export type DraftPage = {
  /** What ofr says about the files. Null when it does not run, so nobody knows. */
  faults: Fault[] | null;
  /** Why the parts below are not complete: a file that cannot be read as YAML. */
  unread?: string;
  /** Differs from what was saved last. */
  unsaved: boolean;
  /** The secrets that a try can be given. `login`: a try cannot sign in without it. */
  keys: { name: string; login: boolean; set: boolean }[];
  stages: DraftStage[];
  workers: DraftWorker[];
  starts: DraftStart[];
  scorers: { name: string; about: string; labels: string[]; model: string }[];
  /** Whether it has a stage that makes it better, and when that starts. */
  improves: { stage: string; start?: string } | null;
  defaults: { model: string; effort: string; secrets: string[] };
};
export type NewTry = { request: string; project: string | null; secrets: string[]; limitUsd: number };
export type DraftStage = {
  id: string;
  name: string;
  worker: string;
  /** A step of the foreman's own conversation. */
  inline: boolean;
  /** Not on the way of ordinary work. */
  apart: boolean;
  /** Has stages of its own, so it is changed in the files. */
  nested: boolean;
  instructions: string;
  outputs: string;
  /** What it shows the person before it goes on. */
  ask?: string;
  next: { to: string; when: string }[];
};
export type DraftWorker = {
  name: string;
  about: string;
  foreman: boolean;
  instructions: string;
  /** Empty for the factory's default. */
  model: string;
  effort: string;
  /** Null for the factory's default. */
  secrets: string[] | null;
  skills: string[];
  stages: string[];
};
export type DraftStart = { name: string; title: string; on: boolean; stage?: string; request: string; cron?: string; triggers: string[] };
/** One change to a draft that needs no knowledge of its files. */
export type DraftChange =
  | { kind: "stage"; stage: string; worker?: string; instructions?: string; outputs?: string; ask?: string | null; next?: { to: string; when: string }[] }
  | { kind: "add-stage"; name: string; worker: string; instructions: string; before: string }
  | { kind: "remove-stage"; stage: string }
  | { kind: "worker"; worker: string; about?: string; instructions?: string; model?: string; effort?: string; secrets?: string[] | null }
  | { kind: "add-worker"; name: string; about: string; instructions: string }
  | { kind: "remove-worker"; worker: string }
  | { kind: "start"; start: string; on?: boolean; cron?: string; request?: string }
  | { kind: "add-start"; name: string; cron: string; request: string }
  | { kind: "remove-start"; start: string };

/** ofr's own settings, which a restart makes effective. For `freeDiskGb`, `runsAtOnce` and `silenceHours`, 0 means no limit. */
export type RuntimeDefaults = {
  sleepMinutes: number;
  endDays: number;
  vcpus: number;
  memoryGb: number;
  freeDiskGb: number;
  runsAtOnce: number;
  silenceHours: number;
};
/** The containers of one workstream together. */
export type Container = { work: string; count: number; isAwake: boolean; bytes?: number };
export type RuntimeView = {
  /** Absent while it does not answer. */
  version?: string;
  spec?: string;
  isService: boolean;
  startsItself: boolean;
  containers: Container[] | null;
  /** Null when the app does not know the settings file. */
  defaults: RuntimeDefaults | null;
  problem?: string;
};

export type InfisicalSettings = { url: string; projectId: string; environment: string; path: string };
export type LangfuseSettings = { url: string; projectId: string };
export type ConnectionsView = {
  /** False when ofrd is not a service here, so that its settings file is not known. */
  canChange: boolean;
  /** Who the GitHub command line tool is signed in as. */
  github?: string;
  /** Absent while ofrd does not answer. */
  slack?: {
    missing: string[];
    checkedAt?: string;
    eventAt?: string;
    refused?: { at: string; reason: string };
    listeners: { factory: string; channels: string[] }[];
  };
  /** Absent also when ofrd is too old for Linear. */
  linear?: {
    missing: string[];
    eventAt?: string;
    refused?: { at: string; reason: string };
    listeners: { factory: string; labels: string[] }[];
  };
  /** Where GitHub, Slack and Linear send events. */
  address?: string;
  /** False until ofrd has started with it. */
  isAddressInUse: boolean;
  /** Where a tunnel has to bring them. */
  listens: string;
  infisical?: InfisicalSettings;
  langfuse?: LangfuseSettings;
};

export type Tally = { passes: number; runs: number };
/** Something a round lets both versions of a factory do. */
export type NewTestTask = {
  title: string;
  request: string;
  /** What the judge looks for. */
  good: string;
  /** What it hears when it asks. */
  answer: string;
  hidden: boolean;
  /** Repositories and the commits they start at. */
  repos: string[];
};
export type TestTask = NewTestTask & { id: string; /** The factory as it is, when it was last compared. */ now?: Tally };
export type Round = {
  id: string;
  number: number;
  /** Of its pull request. Empty without one. */
  title: string;
  state: "working" | "comparing" | "asks" | "waits" | "adopted" | "dropped" | "nothing" | "failed";
  startedAt: string;
  spentUsd: number;
  progress?: { done: number; all: number };
  passed?: { current: Tally; changed: Tally };
};
export type DiffFile = { path: string; lines: { sign: "+" | "-" | " "; text: string }[] };
export type RoundPage = Round & {
  factory: string;
  why: string;
  error?: string;
  url?: string;
  tests: { title: string; hidden: boolean; current: Tally; changed: Tally }[];
  cost?: Record<"current" | "changed", { usd: number; seconds: number }>;
  diff: DiffFile[];
  /** Whether the pull request still holds what was compared, and its newest commit. */
  canDecide?: { head: string; isCompared: boolean };
};
export type QualityView = {
  improves: { stage: string; start?: { name: string; title: string; on: boolean; cron?: string } } | null;
  /** False with an older ofr. */
  canRun: boolean;
  scorers: { name: string; about: string; results: { label: string; count: number; passed: boolean }[] }[];
  roundLimitUsd: number | null;
  /** Where the test tasks are, once there are some. */
  folder?: string;
  tests: TestTask[];
  /** A folder of them that has a mistake in it. */
  unread?: string;
  /** The workstream of a round that is not in `rounds` yet, because its worker has not started. */
  starting?: string;
  rounds: Round[];
};

import { type ReactNode, useState } from "react";
import type { AppState, ConnectionsView } from "../shared/types.ts";
import { call } from "./api.ts";
import { ago, Command, Problem, useAction, useNow, useRead } from "./parts.tsx";
import { Link } from "./router.tsx";
import { Tabs } from "./Settings.tsx";

type Part = { view: ConnectionsView; saved: () => Promise<void> };

/** The other services that factories and the app work with. */
export function Connections({ state }: { state: AppState }) {
  const { found, error, read } = useRead<ConnectionsView>("/connections", [state.ofr]);
  const [isNew, setNew] = useState(false);
  const part = found && { view: found, saved: async () => (setNew(true), await read()) };
  return (
    <>
      <Tabs at="connections" />
      <div className="scroll">
        <div className="page">
          {isNew && (
            <p role="status">
              Saved. <Link to="/settings/runtime">Restart the runtime</Link> to use it.
            </p>
          )}
          <Problem text={error} />
          {part && (
            <>
              <GitHub {...part} />
              <Address {...part} />
              <Slack view={part.view} read={read} />
              <Linear view={part.view} read={read} />
              <Infisical {...part} />
              <Langfuse {...part} />
              {!part.view.canChange && <p className="soft small">The runtime is not a service here, so its settings can only be changed in its own file.</p>}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Service(props: { name: string; about: string; now: string; button?: string; open?: boolean; toggle?: () => void; children?: ReactNode }) {
  return (
    <section className="card" aria-label={props.name}>
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 260 }}>
          <strong>{props.name}</strong>
          <p className="soft small">{props.about}</p>
          <p className="small" style={{ overflowWrap: "anywhere" }}>
            {props.now}
          </p>
        </div>
        {props.button && !props.open && (
          <button type="button" className="button" onClick={props.toggle}>
            {props.button}
          </button>
        )}
      </div>
      {props.open && props.children}
    </section>
  );
}

type Field = { id: string; says: string; value: string; example?: string; isSecret?: boolean; isOptional?: boolean; more?: string };

/** The fields of one service, with Save, Cancel and, when it is on, Turn off. */
function Fields(props: { fields: Field[]; save: (typed: Record<string, string>) => Promise<unknown>; off?: () => Promise<unknown>; close: () => void; children?: ReactNode }) {
  const [typed, setTyped] = useState(() => Object.fromEntries(props.fields.map((f) => [f.id, f.value])));
  const { busy, error, act } = useAction();
  const run = async (f: () => Promise<unknown>) => (await act(f)) && props.close();
  return (
    <form
      className="col"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => props.save(Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, v.trim()]))));
      }}
    >
      {props.children}
      {props.fields.map((f, i) => (
        <label key={f.id} className="field">
          {f.says}
          <input
            type={f.isSecret ? "password" : "text"}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={i === 0}
            value={typed[f.id]}
            placeholder={f.example}
            onChange={(e) => setTyped((t) => ({ ...t, [f.id]: e.target.value }))}
          />
          {f.more && <span className="small">{f.more}</span>}
        </label>
      ))}
      <Problem text={error} />
      <div className="row wrap">
        {props.off && (
          <button type="button" className="button" disabled={busy} onClick={() => void run(props.off as () => Promise<unknown>)}>
            Turn off
          </button>
        )}
        <span className="grow" />
        <button type="button" className="button" onClick={props.close}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || props.fields.some((f) => !f.isOptional && !typed[f.id]?.trim())}>
          {busy ? "Saving" : "Save"}
        </button>
      </div>
    </form>
  );
}

function GitHub({ view }: Part) {
  const [open, setOpen] = useState(false);
  return (
    <Service
      name="GitHub"
      about="Clones projects, creates repositories, opens pull requests."
      now={view.github ? `Signed in as ${view.github}` : "Not signed in"}
      button={view.github ? "Manage" : "Set up"}
      open={open}
      toggle={() => setOpen(true)}
    >
      <p className="soft small">{view.github ? "The app uses the GitHub command line tool. To change the account, run this in a terminal:" : "The app uses the GitHub command line tool, gh. Sign in with it in a terminal:"}</p>
      <Command>gh auth login</Command>
      <p className="soft small">
        Factories have a token of their own, <code>GITHUB_TOKEN</code>, in <Link to="/settings/secrets">Secrets</Link>.
      </p>
    </Service>
  );
}

function Address({ view, saved }: Part) {
  const [open, setOpen] = useState(false);
  return (
    <Service
      name="Public address"
      about="Lets GitHub, Slack and Linear reach this computer. Opens only the address for events, never this app."
      now={view.address ? (view.isAddressInUse ? `On, at ${view.address}` : `${view.address}, once the runtime has started again`) : "Off"}
      {...(view.canChange && { button: view.address ? "Manage" : "Set up" })}
      open={open}
      toggle={() => setOpen(true)}
    >
      <Fields
        fields={[{ id: "address", says: "Address", value: view.address ?? "", example: "https://hooks.example.com" }]}
        save={async ({ address }) => (await call("/connections/address", { address }, "PUT"), await saved())}
        {...(view.address && { off: async () => (await call("/connections/address", undefined, "DELETE"), await saved()) })}
        close={() => setOpen(false)}
      >
        <p className="soft small">
          A tunnel, such as Cloudflare Tunnel or Tailscale Funnel, has to bring the address to <code>{view.listens}</code>. Do not put a sign-in page in front of it: the runtime checks the signature of each event.
        </p>
      </Fields>
    </Service>
  );
}

const manifest = (address: string) => `display_information:
  name: ofr
features:
  bot_user:
    display_name: ofr
    always_online: true
oauth_config:
  scopes:
    bot: [app_mentions:read, channels:history, channels:read, groups:history, groups:read,
          im:history, mpim:history, chat:write, reactions:read, reactions:write,
          users:read, users:read.email]
settings:
  event_subscriptions:
    request_url: ${address}/hooks/slack
    bot_events: [app_mention, message.channels, message.groups, message.im, message.mpim,
                 reaction_added, member_joined_channel]`;

function Slack({ view, read }: { view: ConnectionsView; read: () => Promise<void> }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const { slack } = view;
  const places = slack?.listeners.map((l) => `${l.factory} in ${l.channels.length ? l.channels.map((c) => (c.startsWith("#") ? c : `#${c}`)).join(", ") : "every channel"}`) ?? [];
  const says = !slack
    ? "The runtime does not answer"
    : slack.missing.length
      ? "Not set up"
      : [places.length ? `Listens for ${places.join(" and ")}.` : "Set up. No factory listens yet.", slack.eventAt && `Last event ${ago(slack.eventAt, now)}.`].filter(Boolean).join(" ");
  return (
    <Service
      name="Slack"
      about="Mention a factory in a channel, get its answer in the thread."
      now={says}
      {...(slack && { button: slack.missing.length ? "Set up" : "Manage" })}
      open={open}
      toggle={() => setOpen(true)}
    >
      {slack?.refused && (
        <p className="small">
          The last event was refused {ago(slack.refused.at, now)}: {slack.refused.reason}
        </p>
      )}
      {!view.address ? (
        <div className="row wrap">
          <span className="soft small grow">Slack needs the public address first.</span>
          <button type="button" className="button" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      ) : (
        <Fields
          fields={[
            { id: "SLACK_SIGNING_SECRET", says: "Signing secret", value: "", isSecret: true, isOptional: !slack?.missing.includes("SLACK_SIGNING_SECRET"), more: "Under Basic Information in your Slack app." },
            { id: "SLACK_BOT_TOKEN", says: "Bot token", value: "", isSecret: true, isOptional: !slack?.missing.includes("SLACK_BOT_TOKEN"), example: "xoxb-", more: "Under OAuth & Permissions, once the app is installed to your workspace." },
          ]}
          save={async (typed) => {
            for (const [name, value] of Object.entries(typed)) if (value) await call(`/secrets/${name}`, { for: { kind: "everything" }, value }, "PUT");
            await read();
          }}
          close={() => setOpen(false)}
        >
          <p className="soft small">
            At{" "}
            <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
              api.slack.com/apps
            </a>
            , choose Create New App, From an app manifest, and paste this. Then install the app to your workspace and invite it to the channels.
          </p>
          <Command>{manifest(view.address)}</Command>
        </Fields>
      )}
    </Service>
  );
}

/** Opens Linear's form for a new application, filled in. Its name may not have "Linear" in it. */
const linearApp = (address: string) =>
  `https://linear.app/settings/api/applications/new?manifest=${encodeURIComponent(
    JSON.stringify({
      schemaVersion: "1.0.0",
      distribution: "private",
      display: { name: "ofr", description: "Software factories that work on issues." },
      developer: { name: "ofr" },
      oauth: { client_name: "ofr", client_uri: address, redirect_uris: [address], grant_types: ["authorization_code", "client_credentials"] },
    }),
  )}`;

function Linear({ view, read }: { view: ConnectionsView; read: () => Promise<void> }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const { linear } = view;
  const starts = linear?.listeners.map((l) => (l.labels.length ? `${l.labels.join(" or ")} starts ${l.factory}` : `every label starts ${l.factory}`)) ?? [];
  const says = !linear
    ? view.slack
      ? "Needs a newer runtime. Update the app to get it."
      : "The runtime does not answer"
    : linear.missing.length
      ? "Not set up"
      : [starts.length ? `On an issue, the label ${starts.join(", ")}.` : "Set up. No factory listens yet.", linear.eventAt && `Last event ${ago(linear.eventAt, now)}.`].filter(Boolean).join(" ");
  const field = (id: string, name: string, more: string, isSecret = true) => ({ id, says: name, value: "", isSecret, isOptional: !linear?.missing.includes(id), more });
  return (
    <Service
      name="Linear"
      about="Label an issue to start a factory on it, get its questions and answer as comments."
      now={says}
      {...(linear && { button: linear.missing.length ? "Set up" : "Manage" })}
      open={open}
      toggle={() => setOpen(true)}
    >
      {linear?.refused && (
        <p className="small">
          The last event was refused {ago(linear.refused.at, now)}: {linear.refused.reason}
        </p>
      )}
      {!view.address ? (
        <div className="row wrap">
          <span className="soft small grow">Linear needs the public address first.</span>
          <button type="button" className="button" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      ) : (
        <Fields
          fields={[
            field("LINEAR_CLIENT_ID", "Client ID", "On the application's page.", false),
            field("LINEAR_CLIENT_SECRET", "Client secret", "On the same page."),
            field("LINEAR_WEBHOOK_SECRET", "Signing secret", "On the webhook's page."),
          ]}
          save={async (typed) => {
            for (const [name, value] of Object.entries(typed)) if (value) await call(`/secrets/${name}`, { for: { kind: "everything" }, value }, "PUT");
            await read();
          }}
          close={() => setOpen(false)}
        >
          <p className="soft small">
            You have to be an admin of the Linear workspace. First{" "}
            <a href={linearApp(view.address)} target="_blank" rel="noreferrer">
              create the application
            </a>
            . The form is filled in; check that Client credentials is on.
          </p>
          <p className="soft small">
            Then{" "}
            <a href="https://linear.app/settings/api" target="_blank" rel="noreferrer">
              create a webhook
            </a>{" "}
            for Issues and Comments with this address:
          </p>
          <Command>{`${view.address}/hooks/linear`}</Command>
          <p className="soft small">Last, link each Linear project to its GitHub repository, under the project's resources, so that a factory knows where to work.</p>
        </Fields>
      )}
    </Service>
  );
}

const keep = "Leave it empty to keep the one that is set.";

function Infisical({ view, saved }: Part) {
  const [open, setOpen] = useState(false);
  const on = view.infisical;
  return (
    <Service
      name="Infisical"
      about="Read secrets from Infisical as well as from this computer."
      now={on ? `On, ${on.environment} of project ${on.projectId}` : "Off"}
      {...(view.canChange && { button: on ? "Manage" : "Set up" })}
      open={open}
      toggle={() => setOpen(true)}
    >
      <Fields
        fields={[
          { id: "projectId", says: "Project ID", value: on?.projectId ?? "" },
          { id: "environment", says: "Environment", value: on?.environment ?? "prod" },
          { id: "path", says: "Folder", value: on?.path ?? "/{factory}", isOptional: true, more: "{factory} stands for the factory's name." },
          { id: "url", says: "Address", value: on?.url ?? "", isOptional: true, example: "https://app.infisical.com", more: "Only for an Infisical of your own." },
          { id: "clientId", says: "Client ID", value: "", isOptional: Boolean(on), more: on ? keep : "From a machine identity with Universal Auth that can read the project." },
          { id: "clientSecret", says: "Client secret", value: "", isSecret: true, isOptional: Boolean(on), ...(on && { more: keep }) },
        ]}
        save={async (typed) => (await call("/connections/infisical", typed, "PUT"), await saved())}
        {...(on && { off: async () => (await call("/connections/infisical", undefined, "DELETE"), await saved()) })}
        close={() => setOpen(false)}
      />
    </Service>
  );
}

function Langfuse({ view, saved }: Part) {
  const [open, setOpen] = useState(false);
  const on = view.langfuse;
  return (
    <Service
      name="Langfuse"
      about="Send a trace of every run to Langfuse, prompts and answers included."
      now={on ? `On, ${on.url}` : "Off"}
      {...(view.canChange && { button: on ? "Manage" : "Set up" })}
      open={open}
      toggle={() => setOpen(true)}
    >
      <Fields
        fields={[
          { id: "url", says: "Address", value: on?.url ?? "https://cloud.langfuse.com" },
          { id: "projectId", says: "Project ID", value: on?.projectId ?? "" },
          { id: "secretKey", says: "Secret key", value: "", isSecret: true, isOptional: Boolean(on), example: "sk-lf-", ...(on && { more: keep }) },
        ]}
        save={async (typed) => (await call("/connections/langfuse", typed, "PUT"), await saved())}
        {...(on && { off: async () => (await call("/connections/langfuse", undefined, "DELETE"), await saved()) })}
        close={() => setOpen(false)}
      />
    </Service>
  );
}

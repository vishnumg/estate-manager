import { useEffect, useState } from "react";
import { encode } from "uqr";
import type { AlertKinds, AppState, Device, RemoteView, Way } from "../shared/types.ts";
import { AlertsSwitch } from "./alerts.tsx";
import { call, Refused } from "./api.ts";
import { ago, Command, Dot, Problem, useAction, useNow, useRead } from "./parts.tsx";
import { go } from "./router.tsx";
import { Tabs } from "./Settings.tsx";

/** How the app is opened from elsewhere, who is signed in there, and what they are told. */
export function Phone({ state }: { state: AppState }) {
  const { found, error, read } = useRead<RemoteView>("/remote", []);
  const kinds: [keyof AlertKinds, string][] = [
    ["asks", "something needs my answer"],
    ["delivered", "a workstream delivers"],
    ["problem", "a workstream did not work out"],
    ["turn", "a thread finishes its turn"],
  ];
  const { error: notSet, act } = useAction();
  // Shown at once, since the answer can take a while to reach a phone.
  const [chosen, setChosen] = useState<Partial<AlertKinds>>({});
  const choose = async (kind: keyof AlertKinds, on: boolean) => {
    setChosen((c) => ({ ...c, [kind]: on }));
    await act(() => call("/alerts", { [kind]: on }, "PUT"));
    setChosen(({ [kind]: _, ...rest }) => rest);
  };
  return (
    <>
      <Tabs at="phone" />
      <div className="scroll">
        <div className="page" style={{ gap: 32 }}>
          <Problem text={error} />
          {found && <Ways view={found} read={read} />}
          <section className="col" style={{ gap: 12 }} aria-label="Alerts">
            <h2>Alert me when</h2>
            <div>
              {kinds.map(([kind, says]) => (
                <label key={kind} className="line">
                  <span className="grow">{says}</span>
                  <input type="checkbox" checked={chosen[kind] ?? state.alerts[kind]} onChange={(e) => void choose(kind, e.target.checked)} />
                </label>
              ))}
            </div>
            <Problem text={notSet} />
            {found &&
              (found.local ? (
                <div className="row wrap">
                  <span className="soft small grow">This computer shows them while the app is open in a tab. A phone shows them always, once they are on there.</span>
                  <AlertsSwitch />
                </div>
              ) : (
                <PushSwitch view={found} read={read} />
              ))}
          </section>
          {found && <Devices view={found} read={read} />}
        </div>
      </div>
    </>
  );
}

type Part = { view: RemoteView; read: () => Promise<void> };

/** Runs something that can fail for a reason outside this app, and keeps what helps. */
function useWay() {
  const { busy, error, act } = useAction();
  const [help, setHelp] = useState<{ command?: string; link?: string }>({});
  const attempt = (f: () => Promise<unknown>) =>
    act(async () => {
      setHelp({});
      try {
        await f();
      } catch (e) {
        if (e instanceof Refused) setHelp(e.trouble);
        throw e;
      }
    });
  const trouble = error && (
    <div className="col" style={{ gap: 10 }}>
      <Problem text={error} />
      {help.command && <Command>{help.command}</Command>}
      {help.link && (
        <a href={help.link} target="_blank" rel="noreferrer">
          Open the page for it
        </a>
      )}
    </div>
  );
  return { busy, trouble, attempt };
}

function Ways({ view, read }: Part) {
  const tailscale = useWay();
  const cloudflare = useWay();
  const [setting, setSetting] = useState(false);
  const [address, setAddress] = useState(view.cloudflare?.address ?? "");
  const [emails, setEmails] = useState(view.cloudflare?.emails.join(", ") ?? "");
  const turn = (way: ReturnType<typeof useWay>, f: () => Promise<unknown>) =>
    way.attempt(async () => {
      await f();
      await read();
    });
  const off = (way: Way) => () => call(`/remote/${way}`, undefined, "DELETE");
  return (
    <section className="col" aria-label="Ways in">
      <h2>Open this app on your phone</h2>
      <div className="card" role="group" aria-label="Tailscale">
        <div className="row wrap">
          <div className="grow" style={{ flexBasis: 220 }}>
            <strong>Tailscale</strong>
            <p className="soft small" style={{ overflowWrap: "anywhere" }}>
              {view.tailscale ? view.tailscale.address : "Only your own devices can open it. Install Tailscale on both and sign in to the same account."}
            </p>
          </div>
          {view.local && (
            <button type="button" className={`button${view.tailscale ? "" : " main"}`} disabled={tailscale.busy} onClick={() => void turn(tailscale, view.tailscale ? off("tailscale") : () => call("/remote/tailscale", {}))}>
              {tailscale.busy ? "One moment" : view.tailscale ? "Turn off" : "Turn on"}
            </button>
          )}
        </div>
        {tailscale.trouble}
      </div>
      <div className="card" role="group" aria-label="Cloudflare">
        <div className="row wrap">
          <div className="grow" style={{ flexBasis: 220 }}>
            <strong>Cloudflare</strong>
            <p className="soft small" style={{ overflowWrap: "anywhere" }}>
              {view.cloudflare ? `${view.cloudflare.address}, for ${view.cloudflare.emails.join(" and ")}` : "An address of your own, after signing in with your email. Works without Tailscale on the phone."}
            </p>
          </div>
          {view.local &&
            (view.cloudflare ? (
              <button type="button" className="button" disabled={cloudflare.busy} onClick={() => void turn(cloudflare, off("cloudflare"))}>
                Turn off
              </button>
            ) : (
              !setting && (
                <button type="button" className="button" onClick={() => setSetting(true)}>
                  Set up
                </button>
              )
            ))}
        </div>
        {setting && !view.cloudflare && (
          <form
            className="col"
            onSubmit={(e) => {
              e.preventDefault();
              void turn(cloudflare, () => call("/remote/cloudflare", { address, emails: emails.split(/[\s,;]+/).filter(Boolean) })).then((ok) => ok && setSetting(false));
            }}
          >
            <p className="soft small">
              In Cloudflare, a tunnel has to bring the address to <code>{view.listens}</code>, and an Access application has to ask there who one is. The app refuses an address where Access does not ask.
            </p>
            <label className="field">
              Address
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="factory.example.com" autoCapitalize="none" spellCheck={false} autoFocus />
            </label>
            <label className="field">
              Emails that may sign in
              <input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="you@example.com" autoCapitalize="none" spellCheck={false} />
              <span className="small">The same as in Cloudflare, with commas between them.</span>
            </label>
            {cloudflare.trouble}
            <div className="row">
              <span className="grow" />
              <button type="button" className="button" onClick={() => setSetting(false)}>
                Cancel
              </button>
              <button type="submit" className="button main" disabled={cloudflare.busy || !address.trim() || !emails.trim()}>
                {cloudflare.busy ? "Checking" : "Turn on"}
              </button>
            </div>
          </form>
        )}
        {!setting && cloudflare.trouble}
      </div>
    </section>
  );
}

function Devices({ view, read }: Part) {
  const now = useNow();
  const [invite, setInvite] = useState<{ address: string; minutes: number } | null>(null);
  const { busy, error, act } = useAction();
  const ways = (["tailscale", "cloudflare"] as const).filter((w) => view[w]);
  // The new device shows by itself.
  useEffect(() => {
    if (!invite) return;
    const timer = setInterval(() => void read(), 3_000);
    return () => clearInterval(timer);
  }, [invite]);
  const [count, setCount] = useState(view.devices.length);
  useEffect(() => {
    if (view.devices.length > count) setInvite(null);
    setCount(view.devices.length);
  }, [view.devices.length]);
  const signOut = (d: Device) =>
    act(async () => {
      await call(`/devices/${d.id}`, undefined, "DELETE");
      if (d.here) location.reload();
      else await read();
    });
  return (
    <section className="col" style={{ gap: 12 }} aria-label="Signed-in devices">
      <h2>Signed-in devices</h2>
      <div>
        <div className="line">
          <Dot state="done" />
          <span className="grow">{view.local ? "This computer" : "Your computer"}</span>
          <span className="soft small">always</span>
        </div>
        {view.devices.map((d) => (
          <div key={d.id} className="line" role="group" aria-label={d.name}>
            <Dot state={d.here ? "done" : "stopped"} />
            <span className="grow">
              <span style={{ display: "block" }}>{d.name}</span>
              <span className="soft small">
                {d.here ? "This device" : `Last seen ${ago(d.seenAt, now)}`}, over {d.way === "tailscale" ? "Tailscale" : "Cloudflare"}
                {d.alerts && ", gets alerts"}
              </span>
            </span>
            {(view.local || d.here) && (
              <button type="button" className="button" disabled={busy} onClick={() => void signOut(d)}>
                Sign out
              </button>
            )}
          </div>
        ))}
      </div>
      <Problem text={error} />
      {view.local && ways.length === 0 && <p className="soft small">Turn on a way in first. Then you can add a phone here.</p>}
      {!view.local && <p className="soft small">Devices are added on the computer itself.</p>}
      {view.local &&
        (invite ? (
          <section className="card" aria-label="Add a device">
            <h2>Scan this with the phone&apos;s camera</h2>
            <Code text={invite.address} />
            <p className="soft small">Whoever opens it can sign in, once, within {invite.minutes} minutes. Or open the address there yourself:</p>
            <Command>{invite.address}</Command>
            <div>
              <button type="button" className="button" onClick={() => setInvite(null)}>
                Done
              </button>
            </div>
          </section>
        ) : (
          <div className="row wrap">
            {ways.map((way) => (
              <button key={way} type="button" className="button main" disabled={busy} onClick={() => void act(async () => setInvite(await call("/remote/invites", { way })))}>
                Add a device{ways.length > 1 && ` over ${way === "tailscale" ? "Tailscale" : "Cloudflare"}`}
              </button>
            ))}
          </div>
        ))}
    </section>
  );
}

/** An address as a picture for a camera. */
function Code({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 2 });
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width="220" height="220" shapeRendering="crispEdges" role="img" aria-label="Code to scan" style={{ background: "#fff", borderRadius: 10 }}>
      <path d={path} fill="#000" />
    </svg>
  );
}

const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isApple = /iPhone|iPad/.test(navigator.userAgent);

/** Alerts on this device, also while the app is closed. */
function PushSwitch({ view, read }: Part) {
  const { busy, error, act } = useAction();
  const on = view.devices.find((d) => d.here)?.alerts ?? false;
  if (!canPush)
    return (
      <p className="soft small">
        {isApple
          ? "To get alerts on an iPhone or iPad, choose Share, Add to Home Screen, and open Estate Manager from there."
          : "This browser cannot show alerts while the app is closed."}
      </p>
    );
  const turnOn = async () => {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("The browser blocks alerts from this app. Allow them in its settings, then try again.");
    const worker = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    // One that was made for another key is of no use.
    await (await worker.pushManager.getSubscription())?.unsubscribe();
    const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: view.pushKey }).catch(() => {
      throw new Error("This browser's alert service could not be reached. Try again.");
    });
    const { endpoint, keys } = made.toJSON();
    await call("/push", { push: { endpoint, keys } }, "PUT");
    await read();
  };
  const turnOff = async () => {
    await call("/push", { push: null }, "PUT");
    await (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.unsubscribe();
    await read();
  };
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row wrap">
        <span className="soft small grow">{on ? "This device shows them, also while the app is closed." : "This device does not show them yet."}</span>
        <button type="button" className={`button${on ? "" : " main"}`} disabled={busy} onClick={() => void act(on ? turnOff : turnOn)}>
          {busy ? "One moment" : on ? "Turn off alerts here" : "Turn on alerts here"}
        </button>
      </div>
      <Problem text={error} />
    </div>
  );
}

/** A pressed alert opens its screen in the app that is open already. */
export function followAlerts(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (typeof e.data?.to === "string" && e.data.to.startsWith("/")) go(e.data.to);
  });
}

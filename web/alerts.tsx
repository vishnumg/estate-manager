import { useEffect, useRef, useState } from "react";
import type { AppState } from "../shared/types.ts";
import { asks } from "./Inbox.tsx";
import { go } from "./router.tsx";
import { isWork, linkTo, needsYou } from "./Sidebar.tsx";

const ON = "estate-manager-alerts";
const can = "Notification" in window;
const isOn = () => can && Notification.permission === "granted" && localStorage.getItem(ON) === "on";

/** What is worth an alert now: every open question, and every delivery. */
function news(state: AppState): Map<string, { title: string; body: string; to: string; work: boolean }> {
  const all = new Map<string, { title: string; body: string; to: string; work: boolean }>();
  for (const x of needsYou(state)) all.set(`${x.id} ${(isWork(x) ? x.asks[0]?.id : x.ask?.id) ?? ""}`, { title: asks(x), body: x.title, to: linkTo(x), work: isWork(x) });
  for (const w of state.workstreams)
    if (w.state === "done" || w.state === "failed")
      all.set(`${w.id} ${w.state} ${w.updatedAt}`, { title: `${w.title} ${w.state === "done" ? "is ready" : "did not work out"}`, body: w.factory, to: linkTo(w), work: true });
  return all;
}

/** Shows alerts of the computer while the app is open in a tab that one does not look at. */
export function useAlerts(state: AppState | null): void {
  const known = useRef<Set<string> | null>(null);
  const hadWork = useRef(false);
  useEffect(() => {
    if (!state) return;
    const now = news(state);
    // When ofrd answers for the first time, all its work appears at once, and is not new.
    const first = !hadWork.current && state.ofr === "up";
    if (first) hadWork.current = true;
    const before = known.current;
    known.current = new Set([...(before ?? []), ...now.keys()]);
    if (!before || !isOn() || document.hasFocus()) return;
    for (const [id, { title, body, to, work }] of now) {
      if (before.has(id) || (first && work)) continue;
      // The same tag in two tabs is one alert.
      const alert = new Notification(title, { body, tag: id });
      alert.onclick = () => {
        window.focus();
        go(to);
        alert.close();
      };
    }
  }, [state]);
}

export function AlertsSwitch() {
  const [on, setOn] = useState(isOn);
  const [refused, setRefused] = useState(can && Notification.permission === "denied");
  if (!can) return null;
  const change = async () => {
    if (!on && (await Notification.requestPermission()) !== "granted") return setRefused(true);
    localStorage.setItem(ON, on ? "off" : "on");
    setRefused(false);
    setOn(!on);
  };
  return (
    <button
      type="button"
      className="button"
      aria-pressed={on}
      disabled={refused}
      title={refused ? "The browser blocks alerts from this page. Allow them in its site settings." : "While Estate Manager is open in a tab, this computer tells you when something needs you."}
      onClick={() => void change()}
    >
      {refused ? "Alerts are blocked" : on ? "Alerts are on" : "Turn on alerts"}
    </button>
  );
}

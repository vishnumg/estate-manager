import type { ReactNode } from "react";
import { Top } from "./parts.tsx";
import { Link } from "./router.tsx";

const TABS = [
  ["secrets", "Secrets"],
  ["spending", "Spending"],
  ["connections", "Connections"],
  ["phone", "Phone and alerts"],
  ["runtime", "Runtime"],
] as const;

/** The head of every settings screen. */
export const Tabs = ({ at, children }: { at: (typeof TABS)[number][0]; children?: ReactNode }) => (
  <>
    <Top title="Settings">{children}</Top>
    <nav className="tabs" aria-label="Settings">
      {TABS.map(([id, name]) => (
        <Link key={id} to={`/settings/${id}`} {...(id === at && { "aria-current": "page" as const })}>
          {name}
        </Link>
      ))}
    </nav>
  </>
);

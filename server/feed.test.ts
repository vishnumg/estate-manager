import { expect, test } from "vitest";
import { describeTool, editLines, Feed } from "./feed.ts";

test("names tools in plain words, with paths inside the project", () => {
  expect(describeTool("Read", { file_path: "/p/src/a.ts" }, "/p")).toEqual({ name: "Read", target: "src/a.ts" });
  expect(describeTool("Read", { file_path: "/pa/b" }, "/p").target).toBe("/pa/b");
  expect(describeTool("mcp__ofr__deliver", { title: "The star", path: "star.svg" }, "/p")).toEqual({ name: "Deliver", target: "The star" });
  expect(describeTool("mcp__my_notes__find_page", {}, "/p")).toEqual({ name: "Find page", target: "My notes" });
  expect(describeTool("CronCreate", {}, "/p").name).toBe("Cron create");
});

test("shows only the lines that an edit changes", () => {
  expect(editLines("Edit", { old_string: "a\nb\nc", new_string: "a\nB\nc" })).toEqual([
    { sign: "-", text: "b" },
    { sign: "+", text: "B" },
  ]);
  expect(editLines("Bash", {})).toBeUndefined();
});

test("text that arrives in pieces stays one item", () => {
  const feed = new Feed("/p");
  const piece = (text: string) => feed.take({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  feed.take({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text", text: "" } } });
  const [first] = piece("Hel");
  expect(piece("lo")[0]).toBe(first);
  feed.take({ type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } });
  expect(feed.items).toEqual([{ id: first?.id, kind: "text", text: "Hello" }]);
});

test("what Claude Code wrote for itself is not shown as the user's words", () => {
  const feed = new Feed("/p");
  const user = (content: unknown, more = {}) => feed.take({ type: "user", message: { content }, ...more });
  user("<system-reminder>x</system-reminder>");
  user("a skill's text", { isMeta: true });
  user([{ type: "text", text: "[Request interrupted by user]" }]);
  user("<command-name>/compact</command-name><command-args>now</command-args>");
  user("<local-command-stdout>Compacted</local-command-stdout>");
  user("hello");
  feed.take({ type: "assistant", parent_tool_use_id: "agent", message: { content: [{ type: "text", text: "inside an agent" }] } });
  expect(feed.items.map((i) => (i.kind === "tool" ? "" : `${i.kind}: ${i.text}`))).toEqual([
    "note: Stopped",
    "me: /compact now",
    "note: Compacted",
    "me: hello",
  ]);
});

test("long output is cut, and says by how much", () => {
  const feed = new Feed("/p");
  feed.take({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "x" } }] } });
  feed.take({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "y".repeat(5000) }] } });
  expect(feed.items[0]).toMatchObject({ state: "done", output: expect.stringMatching(/\(1000 more characters\)$/) });
});

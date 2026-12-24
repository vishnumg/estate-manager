import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for the model behind Claude Code, so that tests use the real `claude` without
 * an account. The last thing the user wrote decides the answer:
 * `run: CMD`, `write: FILE`, `file: FILE | TEXT`, `check` (a draft), `ask`, `plan`, `slow`, or anything else to be repeated.
 */
export async function startModel(): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
        res.setHeader("content-type", "application/json");
        return res.end('{"input_tokens":1}');
      }
      const ask = JSON.parse(body);
      const block = answer(ask);
      const message = { id: `msg_${Date.now()}_${Math.random()}`, type: "message", role: "assistant", model: ask.model, usage: { input_tokens: 1, output_tokens: 1 } };
      const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
      if (!ask.stream) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop, stop_sequence: null }));
      }
      res.setHeader("content-type", "text/event-stream");
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", { message: { ...message, content: [], stop_reason: null, stop_sequence: null } });
      if (block.type === "text") {
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        for (const word of block.text.split(/(?<= )/)) {
          send("content_block_delta", { index: 0, delta: { type: "text_delta", text: word } });
          if (block.text.startsWith("Slowly")) await new Promise((r) => setTimeout(r, 400));
        }
      } else {
        send("content_block_start", { index: 0, content_block: { ...block, input: {} } });
        send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
      }
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: object };

// biome-ignore lint: the request is Claude Code's own.
function answer(ask: any): Block {
  const text = (t: string): Block => ({ type: "text", text: t });
  const tool = (name: string, input: object): Block => ({ type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name, input });
  if (!ask.tools?.length) return text("A title");
  const said = ask.messages.filter((m: any) => m.role === "user").map((m: any) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content));
  const result = said.at(-1)?.find((b: any) => b.type === "tool_result");
  if (result) {
    // A plan is a file that Claude Code names in its instructions, and is shown from there.
    const call = ask.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).find((b: any) => b.id === result.tool_use_id);
    if (call?.name === "Write" && call.input.file_path.includes("/plans/")) return tool("ExitPlanMode", {});
    const out = typeof result.content === "string" ? result.content : result.content.map((c: any) => c.text).join("");
    return text(result.is_error ? `It was refused: ${out}` : `It answered: ${out}`);
  }
  const last: string = said.at(-1).filter((b: any) => b.type === "text" && !b.text.startsWith("<")).at(-1)?.text ?? "";
  const m = /^(run|write): (.+)$/m.exec(last);
  if (m?.[1] === "run") return tool("Bash", { command: m[2], description: "Runs it" });
  if (m?.[1] === "write") return tool("Write", { file_path: m[2], content: "one\ntwo\n" });
  const file = /^file: (\S+) \| (.+)$/m.exec(last);
  if (file) return tool("Write", { file_path: file[1], content: file[2]?.replaceAll("\\n", "\n") });
  if (last === "check") return tool("mcp__factory__check_factory", {});
  if (last === "ask")
    return tool("AskUserQuestion", {
      questions: [
        { question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }] },
      ],
    });
  if (last === "plan") {
    const file = /\/[^\s"\\`]*\/plans\/[\w-]+\.md/.exec(JSON.stringify([ask.system, ask.messages]))?.[0];
    return file ? tool("Write", { file_path: file, content: "# The plan\n\n1. Add a page" }) : text("No plan file");
  }
  if (last === "slow") return text("Slowly one two three four five six seven eight nine ten eleven twelve");
  const count = said.filter((c: any) => c.some((b: any) => b.type === "text" && !b.text.startsWith("<"))).length;
  return text(`You said **${last}**. That is message ${count}.`);
}

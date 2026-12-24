import { type Document, isScalar, parseDocument, type Scalar, visit } from "yaml";

/** Texts of more than one line, as they were written. The library would fold them anew. */
const written = new WeakMap<Document, Map<Scalar, { value: unknown; source: string; indent: number }>>();

const indentAt = (text: string, at: number) => /^[ ]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))?.[0].length ?? 0;

/** Reads YAML so that it can be changed and written again, with its comments and line breaks. */
export function readYaml(text: string): Document {
  const doc = parseDocument(text);
  const kept = new Map<Scalar, { value: unknown; source: string; indent: number }>();
  visit(doc, {
    Scalar(_, node) {
      if (!node.range) return;
      const source = text.slice(node.range[0], node.range[1]).replace(/\r?\n$/, "");
      if (source.includes("\n")) kept.set(node, { value: node.value, source, indent: indentAt(text, node.range[0]) });
    },
  });
  written.set(doc, kept);
  return doc;
}

export function showYaml(doc: Document): string {
  const kept = written.get(doc);
  const places: { source: string; indent: number }[] = [];
  const back: (() => void)[] = [];
  visit(doc, {
    Scalar(key, node) {
      const was = key === "key" ? undefined : kept?.get(node);
      if (!was || !isScalar(node) || node.value !== was.value) return;
      const { value, type } = node;
      back.push(() => Object.assign(node, { value, type }));
      Object.assign(node, { value: `kept-text-${places.length}-`, type: "PLAIN" });
      places.push(was);
    },
  });
  try {
    return doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/kept-text-(\d+)-/g, (all, n: string, at: number, text: string) => {
      const place = places[Number(n)];
      if (!place) return all;
      const by = indentAt(text, at) - place.indent;
      const [first, ...rest] = place.source.split("\n");
      return [first, ...rest.map((l) => (by >= 0 ? (l.trim() ? " ".repeat(by) + l : l) : l.replace(new RegExp(`^ {0,${-by}}`), "")))].join("\n");
    });
  } finally {
    for (const undo of back) undo();
  }
}

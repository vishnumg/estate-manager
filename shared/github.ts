/** Reads `owner/name/folder@branch`, or the address of a folder on github.com. */
export function githubPlace(text: string): { repo: string; folder?: string; branch?: string } {
  const typed = text.trim();
  const isAddress = /^(https?:\/\/)?(www\.)?github\.com\//i.test(typed);
  let [place = "", branch] = typed.replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").split(/[?#]/)[0]?.split("@") ?? [];
  let [owner = "", name = "", ...folder] = place.split("/").filter(Boolean);
  if (isAddress && (folder[0] === "tree" || folder[0] === "blob")) {
    // A branch with a slash in it cannot be told from a folder here. `@branch` can say it.
    branch = decodeURIComponent(folder[1] ?? "");
    folder = folder.slice(2).map(decodeURIComponent);
  }
  if (folder.at(-1) === "factory.yaml") folder.pop();
  name = name.replace(/\.git$/, "");
  return { repo: `${owner}/${name}`, ...(folder.length && { folder: folder.join("/") }), ...(branch && { branch }) };
}

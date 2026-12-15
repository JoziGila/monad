// Tag scanning shared by the page (streaming cuts) and the server (filling one element by id), and
// one way to read an element's words as a line.

/** `text` on one line, at most `n` characters. */
export const oneLine = (text, n) => (text || "").trim().replace(/\s+/g, " ").slice(0, n);

export const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Index of the `>` that closes the tag opening at `from`, skipping quoted attribute values; -1 if unfinished. */
export function tagEnd(s, from) {
  let q = null;
  for (let i = from + 1; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ">") return i;
  }
  return -1;
}

// Text and facts out of a picked file. Matter's own code, here because pdf.js is here; the bytes
// come through the host's asset_read, which checks the asking block each time.
import type { FileRef } from "./builtins";
import { getDocument } from "./pdf";

const MAX_TEXT = 900_000; // what a text port carries, with room for the rest of the payload
export type Extracted = { text: string; info: Record<string, string | number | boolean> };

export const extract = async (file: FileRef, bytes: ArrayBuffer, signal: AbortSignal): Promise<Extracted> => {
  const facts = { name: file.name, type: file.mime, bytes: bytes.byteLength };
  const cut = (text: string) => ({ text: text.slice(0, MAX_TEXT), info: { ...facts, characters: text.length, shortened: text.length > MAX_TEXT } });
  if (file.mime !== "application/pdf") return cut(new TextDecoder().decode(bytes));
  const doc = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const pages: string[] = [];
    let size = 0;
    for (let n = 1; n <= doc.numPages && size <= MAX_TEXT; n++) {
      if (signal.aborted) throw { code: "CANCELLED", message: "the app was closed or changed" };
      const content = await (await doc.getPage(n)).getTextContent();
      const page = content.items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
      pages.push(page);
      size += page.length;
    }
    const r = cut(pages.join("\n\n"));
    return { ...r, info: { ...r.info, pages: doc.numPages, shortened: r.info.shortened || pages.length < doc.numPages } };
  } finally {
    await doc.destroy();
  }
};

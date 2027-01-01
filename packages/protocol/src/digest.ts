const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, sortKeys(obj[k])]));
  }
  return value;
};

export const canonicalJson = (value: unknown): string => JSON.stringify(sortKeys(value));

// Web Crypto, so the renderer and Node compute the same digest.
export const digest = async (value: unknown): Promise<string> => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return "sha256:" + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
};

/** Size as it's stored and sent: UTF-8 bytes, not characters. */
export const byteLength = (text: string) => new TextEncoder().encode(text).length;

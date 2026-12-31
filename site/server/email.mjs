// Loose on purpose: the only real check is whether a download link ever reaches it.
const SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The address to store, or null if it can't be one. */
export function cleanEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && SHAPE.test(email) ? email : null;
}

// The waitlist: POST /waitlist {"email"} stores the address in Postgres, GET /health checks the database.
// Env: DATABASE_URL (required), PORT (default 8080), ALLOWED_ORIGINS (comma-separated site origins).
import http from "node:http";
import pg from "pg";
import { cleanEmail } from "./email.mjs";

const { DATABASE_URL, PORT = "8080", ALLOWED_ORIGINS = "" } = process.env;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const db = new pg.Pool({ connectionString: DATABASE_URL, max: 5 });
await db.query(`
  CREATE TABLE IF NOT EXISTS waitlist (
    email text PRIMARY KEY,
    joined_at timestamptz NOT NULL DEFAULT now()
  )`);

// shortcut: no origin list means any site may post here, fine for local dev; set ALLOWED_ORIGINS in production
const origins = ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
const MAX_BODY = 1024;

function cors(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  if (origins.length && !origins.includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origins.length ? origin : "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    Vary: "Origin",
  };
}

function send(res, status, headers, body) {
  res.writeHead(status, { ...headers, "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.pause();
        reject(new RangeError("too big"));
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    try {
      await db.query("SELECT 1");
      return send(res, 200, {}, { ok: true });
    } catch {
      return send(res, 503, {}, { ok: false });
    }
  }

  if (url.pathname !== "/waitlist") return send(res, 404, {}, { error: "not found" });
  const headers = cors(req);
  if (!headers) return send(res, 403, {}, { error: "origin not allowed" });
  if (req.method === "OPTIONS") {
    res.writeHead(204, headers);
    return res.end();
  }
  if (req.method !== "POST") return send(res, 405, headers, { error: "use POST" });

  let email;
  try {
    email = cleanEmail(JSON.parse(await readBody(req)).email);
  } catch (err) {
    if (err instanceof RangeError) {
      res.on("finish", () => req.destroy());
      return send(res, 413, { ...headers, Connection: "close" }, { error: "too big" });
    }
    return send(res, 400, headers, { error: "send JSON like {\"email\": \"you@example.com\"}" });
  }
  if (!email) return send(res, 422, headers, { error: "that doesn't look like an email address" });

  try {
    // Joining twice is not an error, and the reply never says whether someone was already on the list.
    await db.query("INSERT INTO waitlist (email) VALUES ($1) ON CONFLICT (email) DO NOTHING", [email]);
    return send(res, 200, headers, { ok: true });
  } catch (err) {
    console.error("insert failed:", err.message);
    return send(res, 500, headers, { error: "couldn't save that, try again" });
  }
});

server.listen(Number(PORT), () => console.log(`waitlist listening on :${PORT}`));

const stop = () => server.close(() => db.end().then(() => process.exit(0)));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

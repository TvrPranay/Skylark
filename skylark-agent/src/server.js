require("dotenv").config();

if (!process.env.OPENAI_MODEL || process.env.OPENAI_MODEL.trim() === "") {
  console.error("FATAL STARTUP ERROR: OPENAI_MODEL environment variable is not configured.");
  console.error("Please specify it in your local .env file. Exiting...");
  process.exit(1);
}

// Log warning if other configuration keys are missing, but allow startup for health checks
const checkEnv = ["OPENAI_API_KEY", "MONDAY_API_TOKEN", "WORK_ORDERS_BOARD_ID", "DEALS_BOARD_ID"];
const missing = checkEnv.filter(name => !process.env[name] || process.env[name].trim() === "");
if (missing.length > 0) {
  console.warn("WARNING: Some credentials/IDs are missing. The server will start, but queries may fail:");
  missing.forEach(name => console.warn(`  - ${name}`));
}

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { runTurn } = require("./agent");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

// In-memory conversation store, keyed by a session id the client holds
// in localStorage. Fine for a single-instance prototype deployment;
// see Decision Log for what a production version would use instead
// (e.g. Redis / a DB) so state survives restarts and scales horizontally.
const sessions = new Map();
const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour

function getSession(id) {
  const existing = sessions.get(id);
  if (existing && Date.now() - existing.touchedAt < SESSION_TTL_MS) {
    existing.touchedAt = Date.now();
    return existing;
  }
  const fresh = { history: [], touchedAt: Date.now() };
  sessions.set(id, fresh);
  return fresh;
}

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    configured: {
      openai: !!process.env.OPENAI_API_KEY,
      monday: !!process.env.MONDAY_API_TOKEN,
      work_orders_board: !!process.env.WORK_ORDERS_BOARD_ID,
      deals_board: !!process.env.DEALS_BOARD_ID,
    },
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    const { message, sessionId } = req.body || {};
    if (!message || typeof message !== "string") {
      return res.status(400).json({ error: "message (string) is required" });
    }

    const sid = sessionId || crypto.randomUUID();
    const session = getSession(sid);

    const { reply, history } = await runTurn(session.history, message);
    session.history = history;
    session.touchedAt = Date.now();

    res.json({ sessionId: sid, reply });
  } catch (err) {
    console.error("Chat error:", err);
    res.status(500).json({
      error:
        "The agent hit an error talking to monday.com or Claude. " +
        String(err.message || err),
    });
  }
});

app.post("/api/reset", (req, res) => {
  const { sessionId } = req.body || {};
  if (sessionId) sessions.delete(sessionId);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Skylark BI Agent listening on port ${PORT}`);
});

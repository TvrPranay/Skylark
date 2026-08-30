/**
 * monday.js
 * Thin, read-only wrapper around the monday.com GraphQL API (v2).
 *
 * Design principle: NOTHING here is hardcoded to specific column names
 * ("Sector", "Status", etc). We always ask monday.com for the board's
 * real schema first, then normalize items generically based on each
 * column's *type* (status, date, dropdown, numbers, text, ...). This
 * means the agent keeps working even if a founder renames a column or
 * the real CSV import ends up with slightly different fields than we
 * assumed during development.
 */

const fetch = require("node-fetch");

const MONDAY_API_URL = process.env.MONDAY_API_URL || "https://api.monday.com/v2";
const MONDAY_API_TOKEN = process.env.MONDAY_API_TOKEN;

const BOARDS = {
  work_orders: {
    id: process.env.WORK_ORDERS_BOARD_ID,
    label: "Work Orders",
  },
  deals: {
    id: process.env.DEALS_BOARD_ID,
    label: "Deals",
  },
};

// Simple in-memory cache to avoid hammering the monday.com API on every
// chat turn (the agent may call the same board multiple times while
// reasoning through a single question). 5 minute TTL is enough to feel
// "live" for a founder while protecting against rate limits.
const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { value, at: Date.now() });
}

function validateReadOnlyQuery(query) {
  // Normalize the query (strip out comments and convert to lowercase)
  const normalized = query.replace(/#.*/g, "").toLowerCase();

  // Block the core mutation query type and common modification keywords
  const blockedKeywords = [
    "mutation",
    "create_item",
    "update_column_value",
    "change_column_value",
    "change_multiple_column_values",
    "create_board",
    "create_group",
    "delete_item",
    "delete_board",
    "archive_item"
  ];

  for (const keyword of blockedKeywords) {
    if (normalized.includes(keyword)) {
      throw new Error(`Security Violation: Write operations (mutations/updates/deletions) are strictly blocked. Attempted keyword: "${keyword}"`);
    }
  }
}

async function mondayRequest(query, variables = {}) {
  if (!MONDAY_API_TOKEN) {
    throw new Error(
      "MONDAY_API_TOKEN is not set. Add it to your .env file (see .env.example)."
    );
  }

  // Enforce programmatic read-only mutation guard
  validateReadOnlyQuery(query);

  const maxRetries = 3;
  let attempt = 0;
  let delay = 1000; // Start with 1s retry delay

  while (attempt < maxRetries) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000); // 15-second timeout

      const res = await fetch(MONDAY_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: MONDAY_API_TOKEN,
          "API-Version": "2024-10",
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Handle Rate Limiting (429) or Transient Errors (5xx)
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        attempt++;
        if (attempt >= maxRetries) {
          throw new Error(`monday.com API HTTP ${res.status} after ${maxRetries} attempts.`);
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay *= 2;
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`monday.com API HTTP ${res.status}: ${text}`);
      }

      const json = await res.json();
      if (json.errors) {
        // Some rate limits/complexity errors are returned inside the GraphQL error array with HTTP 200
        const isRateLimitError = json.errors.some(e =>
          e.message?.toLowerCase().includes("rate limit") ||
          e.message?.toLowerCase().includes("complexity limit")
        );
        if (isRateLimitError && attempt < maxRetries) {
          attempt++;
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay *= 2;
          continue;
        }

        throw new Error(
          `monday.com API error: ${json.errors.map((e) => e.message).join("; ")}`
        );
      }
      return json.data;
    } catch (err) {
      if (err.name === "AbortError") {
        attempt++;
        if (attempt >= maxRetries) {
          throw new Error(`monday.com request timed out after 15 seconds (attempted ${maxRetries} times).`);
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay *= 2;
        continue;
      }
      throw err;
    }
  }
}

function resolveBoard(boardKey) {
  const board = BOARDS[boardKey];
  if (!board || !board.id) {
    throw new Error(
      `Unknown or unconfigured board key "${boardKey}". Valid keys: ${Object.keys(
        BOARDS
      ).join(", ")}. Check WORK_ORDERS_BOARD_ID / DEALS_BOARD_ID in .env.`
    );
  }
  return board;
}

/** List the boards the agent knows about (for the LLM to discover). */
function listBoardKeys() {
  return Object.entries(BOARDS)
    .filter(([, b]) => !!b.id)
    .map(([key, b]) => ({ key, label: b.label, id: b.id }));
}

/**
 * Fetch a board's live column schema — the source of truth for how to
 * interpret that board's items. Cached briefly since schema rarely changes
 * within a conversation.
 */
async function getBoardSchema(boardKey) {
  const board = resolveBoard(boardKey);
  const cacheKey = `schema:${board.id}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const query = `
    query ($ids: [ID!]) {
      boards(ids: $ids) {
        id
        name
        items_count
        columns {
          id
          title
          type
          settings_str
        }
      }
    }
  `;
  const data = await mondayRequest(query, { ids: [board.id] });
  const b = data.boards?.[0];
  if (!b) throw new Error(`Board "${boardKey}" (id ${board.id}) not found or not accessible with this token.`);

  const result = {
    key: boardKey,
    id: b.id,
    name: b.name,
    items_count: b.items_count,
    columns: b.columns.map((c) => ({ id: c.id, title: c.title, type: c.type })),
  };
  cacheSet(cacheKey, result);
  return result;
}

/**
 * Turn monday.com's raw column_values into a flat, LLM-friendly object
 * keyed by column TITLE (not internal id), using the human-readable
 * `text` field monday.com already computes for every column type.
 * Also tracks which fields were null/empty for data-quality reporting.
 */
function normalizeItem(rawItem, schema) {
  const values = {};
  const missingFields = [];

  // Initialize all columns in the schema to null to ensure they are represented
  for (const col of schema.columns) {
    values[col.title] = null;
  }

  const titleById = new Map(schema.columns.map((c) => [c.id, c.title]));
  for (const cv of rawItem.column_values) {
    const title = titleById.get(cv.id) || cv.id;
    const text = cv.text && cv.text.trim() !== "" ? cv.text.trim() : null;
    values[title] = text;
  }

  // Identify missing fields (any column in schema that has a null value)
  for (const col of schema.columns) {
    if (values[col.title] === null) {
      missingFields.push(col.title);
    }
  }

  return {
    id: rawItem.id,
    name: rawItem.name,
    values,
    missing_fields: missingFields,
  };
}

/**
 * Fetch items for a board, paginated. Returns normalized items plus a
 * cursor for the next page (monday.com's `next_items_page` cursor model)
 * and a lightweight data-quality summary for this page.
 */
async function getBoardItems(boardKey, { cursor = null, limit = 100 } = {}) {
  const board = resolveBoard(boardKey);
  const schema = await getBoardSchema(boardKey);

  const query = cursor
    ? `
      query ($cursor: String!, $limit: Int!) {
        next_items_page(cursor: $cursor, limit: $limit) {
          cursor
          items {
            id
            name
            column_values { id text }
          }
        }
      }
    `
    : `
      query ($ids: [ID!], $limit: Int!) {
        boards(ids: $ids) {
          items_page(limit: $limit) {
            cursor
            items {
              id
              name
              column_values { id text }
            }
          }
        }
      }
    `;

  const variables = cursor
    ? { cursor, limit }
    : { ids: [board.id], limit };

  const data = await mondayRequest(query, variables);
  const page = cursor ? data.next_items_page : data.boards?.[0]?.items_page;

  if (!page) {
    return { board: schema.name, items: [], next_cursor: null, data_quality: {} };
  }

  const items = page.items.map((it) => normalizeItem(it, schema));

  // Aggregate per-column null counts for this page, so the agent can
  // proactively warn the founder about data completeness.
  const nullCounts = {};
  for (const col of schema.columns) {
    nullCounts[col.title] = 0;
  }
  for (const item of items) {
    for (const field of item.missing_fields) {
      nullCounts[field] = (nullCounts[field] || 0) + 1;
    }
  }

  return {
    board: schema.name,
    board_key: boardKey,
    items,
    item_count: items.length,
    next_cursor: page.cursor || null,
    data_quality: {
      items_on_page: items.length,
      null_counts_by_column: nullCounts,
    },
  };
}

/**
 * Convenience helper: fetch ALL items across all pages, up to a safety
 * cap. Used by the tool layer so the LLM doesn't have to manage
 * pagination itself for boards of the size expected in this assignment
 * (hundreds, not tens of thousands, of rows).
 */
async function getAllBoardItems(boardKey, { hardCap = 1000 } = {}) {
  const board = resolveBoard(boardKey);
  const cacheKey = `items:${board.id}:${hardCap}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  let cursor = null;
  let all = [];
  let boardName = null;
  let nullCounts = {};

  do {
    const page = await getBoardItems(boardKey, { cursor, limit: 100 });
    boardName = page.board;
    all = all.concat(page.items);
    for (const [k, v] of Object.entries(page.data_quality.null_counts_by_column || {})) {
      nullCounts[k] = (nullCounts[k] || 0) + v;
    }
    cursor = page.next_cursor;
  } while (cursor && all.length < hardCap);

  const result = {
    board: boardName,
    board_key: boardKey,
    items: all,
    item_count: all.length,
    truncated: all.length >= hardCap,
    data_quality: {
      total_items: all.length,
      null_counts_by_column: nullCounts,
    },
  };

  cacheSet(cacheKey, result);
  return result;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  BOARDS,
  listBoardKeys,
  getBoardSchema,
  getBoardItems,
  getAllBoardItems,
  clearCache,
};

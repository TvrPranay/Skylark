/**
 * tools.js
 * Tool schemas given to Claude, plus the executor that dispatches a
 * tool_use block to the right monday.js function. Keeping this generic
 * (list_boards / get_board_schema / get_board_items) rather than
 * hardcoding narrow tools like "get_deals_by_sector" is a deliberate
 * choice — see Decision Log — so the agent can answer open-ended
 * founder questions we didn't anticipate, instead of only the ones we
 * built bespoke tools for.
 */

const monday = require("./monday");

const TOOLS = [
  {
    type: "function",
    function: {
      name: "list_boards",
      description: "List the monday.com boards this agent has access to (Work Orders and Deals), with their board keys, names, and monday.com board IDs. Call this first if you're unsure which board key to use.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_board_schema",
      description: "Get the live column schema (titles and monday.com column types, e.g. status/date/dropdown/numbers/text/people) for a board. ALWAYS call this before get_board_items for a board you haven't inspected yet in this conversation — real column names/types may differ from what you'd assume, since this is real-world messy data.",
      parameters: {
        type: "object",
        properties: {
          board_key: {
            type: "string",
            enum: ["work_orders", "deals"],
            description: "Which board to inspect.",
          },
        },
        required: ["board_key"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_board_items",
      description: "Fetch all items (rows) from a board, normalized into {id, name, values, missing_fields} per item, plus a data_quality summary (null counts per column). Column values are keyed by their real column TITLE from the schema. Values may be null — treat that as missing data, not zero/empty, and factor it into your confidence and caveats. For large boards this is capped and will report truncated:true if not all rows were returned.",
      parameters: {
        type: "object",
        properties: {
          board_key: {
            type: "string",
            enum: ["work_orders", "deals"],
            description: "Which board to fetch items from.",
          },
        },
        required: ["board_key"],
      },
    },
  },
];

async function executeTool(name, input) {
  switch (name) {
    case "list_boards":
      return monday.listBoardKeys();
    case "get_board_schema":
      return monday.getBoardSchema(input.board_key);
    case "get_board_items":
      return monday.getAllBoardItems(input.board_key);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

module.exports = { TOOLS, executeTool };

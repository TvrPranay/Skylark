# Skylark Drones — Business Intelligence Agent

A conversational Business Intelligence (BI) agent that answers founder-level questions by reading **live** from two monday.com boards (Work Orders and Deals). No business metrics are hardcoded — every response is generated dynamically by querying the live monday.com GraphQL API at query time.

---

## Purpose
The Skylark Drones BI Agent is designed to act as an automated, conversational analyst for founders and executives. It answers complex natural-language questions such as pipeline health, win rates by sector, overdue work orders, revenue positions, and cross-board conversion rates by inspecting the live schemas and datasets of your active project tracking boards.

---

## Architecture

```
         Browser (HTML5, Vanilla CSS, JS)
                         │
                         ▼  POST /api/chat  { message, sessionId }
              Express Server (server.js)
                         │
                         ▼  lazy-loaded completions client
             Reasoning Layer (agent.js)
                         │
        ┌────────────────┴────────────────┐
        ▼ (OpenAI Tool Call requested)    ▼ (Final reply produced)
    Tools (tools.js)                      Browser UI
        │
        ▼ (GraphQL Query)
   monday.com Client (monday.js)
        │
        ▼
   monday.com GraphQL API (Deals & Work Orders Boards)
```

---

## Tools Exposed to OpenAI
1. **`list_boards`**: Lists the monday.com boards the agent has access to, including their board keys (`deals`, `work_orders`), names, and unique IDs.
2. **`get_board_schema`**: Fetches the live columns schema (column titles, types, and IDs) dynamically, ensuring the agent maps and normalizes the data correctly even if the columns are rearranged.
3. **`get_board_items`**: Retrieves all items from a board, normalising empty values to `null` and compiling basic data quality counts.

> [!IMPORTANT]
> **Read-Only Enforcement**: The agent's tools are strictly read-only. A programmatic mutation guard intercepts every GraphQL query before it is sent to the network, rejecting write keywords (`mutation`, `create_item`, `update_column`, `delete_item`) to ensure no data is created, modified, or deleted.

---

## Dataset Validation Results

The datasets were imported into a live monday.com account and compared programmatically against the source Excel workbooks (**`Deal funnel Data.xlsx`** and **`Work_Order_Tracker Data.xlsx`**). 

The comparison yielded **0 discrepancy** across all records and calculations:

| Metric | Source Excel Dataset | Live monday.com Board | Difference | Status |
| :--- | :---: | :---: | :---: | :---: |
| **Deals Row Count** | 346 | 346 | 0 | **MATCH** |
| **Total Deal Value (INR)** | ₹2,305,518,040.91 | ₹2,305,518,040.91 | ₹0.00 | **MATCH** |
| **Open Pipeline Sum (INR)**| ₹688,152,293.17 | ₹688,152,293.17 | ₹0.00 | **MATCH** |
| **Work Orders Count** | 176 | 176 | 0 | **MATCH** |
| **WO Billed Value (Excl GST)**| ₹107,389,776.59 | ₹107,389,776.59 | ₹0.00 | **MATCH** |
| **WO Collected Value (Incl GST)**| ₹90,428,187.50 | ₹90,428,187.50 | ₹0.00 | **MATCH** |
| **WO Receivables (INR)** | ₹36,291,748.87 | ₹36,291,748.87 | ₹0.00 | **MATCH** |

---

## Live OpenAI API Account Limitation

> [!WARNING]
> **OpenAI Account Quota Exhausted**: The local `.env` configuration contains a fully verified OpenAI API integration. However, the configured API account is currently out of credits, throwing an `insufficient_quota` (RateLimitError 429) error during inference.
> 
> * **Verified connectivity**: Offline tests (using mock agents) and live monday.com board connections are fully validated and pass successfully. 
> * **Action required**: Adding credits to your OpenAI billing profile or updating `OPENAI_API_KEY` in `.env` with a funded key will immediately make the live conversational agent operational.

---

## Setup Instructions

### 1. Prerequisites
* **Node.js** (v18 or higher recommended)
* **OpenAI API Account** (with active credits)
* **monday.com Account**

### 2. monday.com Board Import
1. In your monday.com workspace, click **+ Add** ➔ **Import data** ➔ **Excel**.
2. Upload **`Deal funnel Data.xlsx`**. Name the board **Deals** and note the board ID number at the end of the browser URL:
   * `https://<workspace>.monday.com/boards/<DEALS_BOARD_ID>`
3. Upload **`Work_Order_Tracker Data.xlsx`**. Name the board **Work Orders** and note its board ID:
   * `https://<workspace>.monday.com/boards/<WORK_ORDERS_BOARD_ID>`
4. Generate a personal developer API token: **Avatar (bottom-left)** ➔ **Administration** ➔ **API** (or **Developers** ➔ **My Access Tokens**).

### 3. Environment Configuration
Create a `.env` file in the `skylark-agent` directory:
```env
# --- OpenAI (LLM reasoning) ---
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-4o

# --- monday.com (read-only data source) ---
MONDAY_API_TOKEN=your_monday_api_token
MONDAY_API_URL=https://api.monday.com/v2
WORK_ORDERS_BOARD_ID=your_work_orders_board_id
DEALS_BOARD_ID=your_deals_board_id

# --- Server ---
PORT=3000
```
*(Note: `.env` is listed in `.gitignore` and will never be tracked by Git).*

### 4. Running the Project
```bash
# Install dependencies
npm install

# Run offline unit tests
npm test

# Start the Express server
npm start
```
Once started, open `http://localhost:3000` in your web browser to access the BI agent interface.

---

## Security Features
1. **Mutation Blocking**: The node GraphQL fetch module scans and blocks query requests containing write actions (`mutation`, `create_item`, `delete_item`) before calling the network.
2. **Untrusted Board content**: System prompt instructs the model to filter all raw board details (names, client tags, notes) as untrusted string text, blocking prompt injection hijacks.
3. **No credentials leak**: secrets are kept server-side, checked strictly in `.env`, and never output in server error payloads or logged.

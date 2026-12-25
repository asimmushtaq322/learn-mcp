# Step 03 notes: Resources and Prompts — The Other Two MCP Primitives

Live server: https://learn-mcp-step-03.asimmushtaq322.workers.dev/mcp
Route: FDE Hackathon
Hours: in class ___ · at home ___ · total ___

> [!NOTE]
> **Client Goal (Stockroom):** Sales reps want to attach an account's notes directly to a conversation (`note://{id}`), and managers want a one-click prompt template (`summarize_notes`) to summarize the week's notes—while keeping all 4 tools so every client still works.

---

## What I built and how to run it

Step 03 upgrades our Step 02 KV-backed Notes server into a **complete three-primitive MCP server** on Cloudflare Workers (`learn-mcp-step-03`), bound to its own KV namespace `NOTES` (`1e8f1cd15c1f4eea935c396c9a041d61`):

```mermaid
flowchart LR
    U["User / AI App"] -->|"Model chooses"| T["Tools (create_note, list_notes, get_note, delete_note)"]
    U -->|"App / User attaches"| R["Resources (note://{id} via resources/list & resources/read)"]
    U -->|"User picks from / menu"| P["Prompt (summarize_notes via prompts/get)"]
    T --> KV["Cloudflare Workers KV (env.NOTES)"]
    R --> KV
    T -.->|"mcpHandler.notify.resourcesChanged()"| L["Open subscriptions/listen streams"]
```

![The Agent Factory Stack](../assets/diagram-agent-factory-stack-light.png)

### Commands (inside `step-03-resources-and-prompts/`)

```powershell
cd d:\heckaton\learn-mcp\step-03-resources-and-prompts
npm install          # install dependencies
npm run typecheck    # generate Worker types + tsc
npm test             # run all 4 Vitest tests in workerd
npm run build        # bundle with cf / Vite
npm run dev          # run local Worker for MCP Inspector & curl
npm run deploy       # deploy learn-mcp-step-03 to Cloudflare
```

Verified results before deploy:
- `npm run typecheck` → **Passed (0 errors)**
- `npm test` → **4 / 4 tests passed** (`tools/list`, `resources/templates/list`, `resources/list` + `resources/read` + missing-URI error, `prompts/get` with/without `tag`, and `subscriptions/listen` ack for `resourcesListChanged: true`)
- `npm run build` → **Passed (115 modules bundled)**
- Live endpoint verified on `resources/templates/list` and `prompts/get`.

---

## My decisions

### 1. Tool, Resource, or Prompt? (Feature Breakdown)

| Feature | Primitive | Who Controls It | Why It Belongs Here |
| --- | --- | --- | --- |
| `create_note`, `delete_note` | **Tool** | AI Model | Changes data in Workers KV; needs Zod validation and `destructiveHint: true` on delete. |
| `list_notes`, `get_note` | **Tool** *(kept as fallback)* | AI Model | ChatGPT and Claude show Resources differently; keeping read tools ensures every client can still find and read notes. |
| `note://{id}` (`account-note`) | **Resource & Template** | Host App / User | Read-only data with a fixed URI address (`resources/list`, `resources/read`, plus `id` autocomplete). Reading never causes side effects. |
| `summarize_notes` | **Prompt** | User | A repeatable message template with an optional `tag` argument (`prompts/get`) that instructs the model to use the notes resources and tools. |

### 2. Why MCP Prompts Are Rarely Used Today vs. Skills over MCP (Step 10)
- **MCP Prompts** (`prompts/get`) require the **user** to open a menu/slash command and pick them manually. Different chat apps expose prompts differently (or hide them).
- **Skills over MCP** (built in Step 10 as `skill://` resources) are loaded **by the AI model on demand** whenever a task needs that procedure—and work consistently across clients.
- **Resources still matter everywhere:** Even when Prompts take a back seat, **MCP Resources** (`resources/read`) power interactive UI widgets (`ui://` in Step 09) and Skills (`skill://` in Step 10)!

![Why Resources matter for Skills and Widgets](../assets/diagram-skills-over-mcp-light.png)

### 3. Notifications (`subscriptions/listen`) & `workerd` Discovery
- When `create_note` or `delete_note` runs, `src/index.ts` calls `mcpHandler.notify.resourcesChanged()` to publish `notifications/resources/list_changed` on the handler's in-process event bus.
- **Why it only reaches clients on the same handler:** In `workerd` / stateless Workers, each HTTP request runs in its own I/O context (and Cloudflare can run multiple Worker copies worldwide), so an in-memory bus only reaches `subscriptions/listen` streams on that exact instance—and in `workerd` unit tests, one `fetch()` request cannot write directly into another request's `ReadableStream` (`Cannot perform I/O on behalf of a different request`). That is completely fine for Step 03; durable cross-instance notifications arrive with **Durable Objects** (Step 11) and **Events** (Step 15).
- **Compatibility date note:** Updated `compatibilityDate` in `cloudflare.config.ts` to `"2026-12-22"` (the newest date supported by the installed `workerd@1.20261208.1` binary, with Node.js compatibility enabled by default).

### 4. Watching `notifications/resources/list_changed` Locally with `curl`
Start `npm run dev` inside `step-03-resources-and-prompts/`, then in two terminals:

1. **Terminal 1 — Open a `subscriptions/listen` stream (2026-07-28 envelope):**
   ```powershell
   curl.exe -N -X POST http://localhost:8787/mcp `
     -H "Content-Type: application/json" `
     -H "Accept: text/event-stream, application/json" `
     -H "MCP-Protocol-Version: 2026-07-28" `
     -H "Mcp-Method: subscriptions/listen" `
     -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0"}},"notifications":{"resourcesListChanged":true}}}'
   ```
2. **Terminal 2 — Create a note while Terminal 1 stays open:**
   ```powershell
   curl.exe -X POST http://localhost:8787/mcp `
     -H "Content-Type: application/json" `
     -H "Accept: application/json, text/event-stream" `
     -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"account":"Karachi Foods","category":"call","title":"Notify check","body":"Testing listChanged"}}}'
   ```

---

## Client Support & Testing Notes

- **MCP Inspector (`npx @modelcontextprotocol/inspector`):** Shows all 3 tabs (**Tools**, **Resources** including `note://{id}` template, and **Prompts** including `summarize_notes`).
- **ChatGPT (custom MCP server):** Tested live against `https://learn-mcp-step-03.asimmushtaq322.workers.dev/mcp` (`chatgpt.png` & `chatgpt-2.png`). ChatGPT called `create_note` (saving note **`e9c1da0c`** for `Lahore Traders`, `pricing`), `list_notes`, and `get_note` seamlessly to generate the pricing summary. Live `resources/list` and `resources/read` (`note://e9c1da0c`) were then verified directly against the server and returned the note created by ChatGPT. ChatGPT's custom MCP connector UI focuses on tools and does not expose separate `resources/*` or `prompts/*` pickers in the chat composer yet, which confirms why keeping the 4 tools alongside resources and prompts is essential.
- **Claude (`claude.ai` / Claude Desktop):** Not captured in this run (`chatgpt.png` and `chatgpt-2.png` verify live ChatGPT execution).

![ChatGPT calling create_note on Step 03](./chatgpt.png)

![ChatGPT listing and summarizing notes on Step 03](./chatgpt-2.png)

---

## Practice

_(Complete the 15 practice questions in `step-03-resources-and-prompts/README.md` on your own or with the `practice-questions` skill, then record `Practice: 1 ..., 2 ...` here.)_

---

## Reflection

- What I learned: How the three MCP primitives split control (Tools = model, Resources = app/user, Prompts = user), how `ResourceTemplate` exposes `note://{id}` safely, and why Resources remain essential for `ui://` widgets and `skill://` skills.
- What was hard, and how I got past it: Matching the installed `workerd` max `compatibilityDate` (`2026-12-22`), assembling the full 2026-07-28 `_meta` + `Mcp-Method` headers for `subscriptions/listen`, and seeing why cross-request `ReadableStream` writes hit `workerd`'s I/O boundary.
- What I will learn next on my own: Adding user sign-in, companies (tenants), and roles with **Better Auth** and **Cloudflare D1** in Step 04 (`step-04-auth`).

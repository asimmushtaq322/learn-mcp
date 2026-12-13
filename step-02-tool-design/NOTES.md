Live `/mcp` URL: https://learn-mcp-step-02.asimmushtaq322.workers.dev/mcp

# Step 02 Notes: Designing Good Tools + Workers KV (`learn-mcp-step-02`)

Step 02 turns our Step 01 demo into Stockroom's **sales account notes** server backed by **Cloudflare Workers KV**, demonstrating why tool names, descriptions, Zod schemas, safety annotations, structured outputs, and recoverable errors matter so much in MCP apps.

![From traditional web app to connector-native MCP app](../assets/diagram-mcp-app-shift-light.png)

---

## 1. What We Built

| Tool | Safety Annotations | What it does |
| --- | --- | --- |
| `list_notes` | `readOnlyHint: true`, `destructiveHint: false` | Returns a paged list of short note summaries (`limit` + `cursor`), optionally filtered by `account` or `category` enum |
| `get_note` | `readOnlyHint: true`, `destructiveHint: false` | Fetches one full note by ID and wraps the body with an untrusted-data notice (`untrustedUserDataNotice`) |
| `create_note` | `readOnlyHint: false`, `destructiveHint: false` | Validates `account`, `category` (`call`, `follow-up`, `pricing`, `general`), `title`, and `body` with Zod 4 and saves to KV |
| `delete_note` | `readOnlyHint: false`, `destructiveHint: true` | Permanently removes a note from KV after confirming it exists (clear error if missing) |

### Key Files
- [`src/index.ts`](./src/index.ts) — Registers the 4 tools inside a fresh per-request `McpServer` factory served by stateless `createMcpHandler` at `/mcp`.
- [`src/notes.ts`](./src/notes.ts) — Workers KV storage helpers (`createNote`, `getNote`, `deleteNote`, `listNotes`) using KV metadata for fast paged summaries.
- [`src/bad-tool-example.ts`](./src/bad-tool-example.ts) — Deliberately messy unregistered `manage_data` tool for learning comparison.
- [`TOOL-DESIGN-COMPARISON.md`](./TOOL-DESIGN-COMPARISON.md) — Side-by-side breakdown of why good tool design outperforms vague single-tool wrappers.
- [`test/index.test.ts`](./test/index.test.ts) — 4 Vitest integration tests running in `workerd` with real Miniflare KV.
- [`cloudflare.config.ts`](./cloudflare.config.ts) — Worker `learn-mcp-step-02` (`compatibilityDate: "2026-12-13"`) bound to KV namespace `NOTES` (`5fb2d7777e314778829544d926ac9301`).

---

## 2. Why Workers KV Instead of Worker Memory?

Cloudflare runs your Worker inside lightweight V8 **isolates** across many locations. A module-level JavaScript `Map` lives only inside one isolate and disappears when requests hit another copy. **Workers KV** stores notes outside the Worker so every copy worldwide shares the same data (eventually consistent within ~60 seconds, which fits account notes well; transactional sales records move to Neon Postgres in Step 05).

![Isolates vs Containers](../assets/diagram-isolates-vs-containers-light.png)

---

## 3. Checks, Deploy & Live Test Prompts

Verified results:
- `npm run typecheck` (`cf workers types && tsc`) → **Passed (0 errors)**
- `npm test` (`vp test --run`) → **4 / 4 tests passed** (tool annotations, KV create/list/get/delete lifecycle, recoverable missing-ID errors + enum rejection, and 10 concurrent `create_note` calls)
- `npm run build` (`cf build`) → **Passed (115 modules bundled)**
- `npm run deploy` (`cf deploy`) → **Live at `https://learn-mcp-step-02.asimmushtaq322.workers.dev/mcp`**
- Verified live in **ChatGPT**: `create_note` saved `[bfac5479]` (`Karachi Foods`, `call`) into Cloudflare Workers KV (`list_notes` confirmed it persisted):

![ChatGPT calling create_note on the live Step 02 MCP server](./chatgpt.png)

### 5 Natural Prompts to Test Tool Selection in ChatGPT / Claude
Try these without naming any tool:
1. *"Save a call note for Karachi Foods: spoke with Ali, they want an updated price list on Friday."* → should call `create_note`
2. *"What notes do we have so far for Karachi Foods?"* → should call `list_notes`
3. *"Open the full details of that Karachi Foods note."* → should call `get_note`
4. *"Remove that test note for Karachi Foods."* → should ask for confirmation (`destructiveHint: true`) and call `delete_note`
5. *"Look up note ID does-not-exist-99."* → should recover gracefully from `isError: true` and offer to list existing notes

---

## 4. Reflection

- **What I learned:** How tool names, descriptions, Zod 4 enums/limits, `structuredContent`, and `readOnlyHint` / `destructiveHint` annotations guide the AI model to choose and safely run tools backed by Workers KV.
- **What was hard and how I got past it:** Checking the exact `cf` 1.1 `bindings.kv({ id })` syntax in `@cloudflare/config` and testing KV list pagination + filtering cleanly inside Vitest's `workerd` runtime.
- **What I will learn next on my own:** Exposing read-only data as **MCP Resources** and reusable templates as **MCP Prompts** in Step 03 (`step-03-resources-and-prompts`).

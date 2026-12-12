Live `/mcp` URL: https://learn-mcp-step-01.asimmushtaq322.workers.dev/mcp

# Step 01 Notes: From Zero to a Live Remote MCP Server (`learn-mcp-step-01`)

A complete, beginner-friendly guide to everything we set up, built, troubleshot, tested, and deployed from the very first step through Step 01. Anyone following these notes can reproduce the exact same setup on Windows.

---

## 1. Big Picture: What We Built

We built a **remote MCP (Model Context Protocol) server** running on **Cloudflare Workers** at `/mcp` using **Streamable HTTP** (MCP spec `2026-07-28`, MCP SDK v2).

AI apps like **ChatGPT** and **Claude** connect to this single HTTPS URL and can call two tools:

| Tool | Inputs | What it returns |
| --- | --- | --- |
| `greet` | `name` (required string, 1–100 chars) | A friendly greeting for that person + structured JSON |
| `get_time` | `timezone` (optional IANA timezone, defaults to `UTC`) | Current formatted date/time + ISO UTC timestamp (or a recoverable error if the timezone is invalid) |

![The Agent Factory Stack](../assets/diagram-agent-factory-stack-light.png)

---

## 2. Step-by-Step Journey (From Prompt 1 to Live Deployment)

### Step A — Fork and Clone the Repository
1. **Authenticated GitHub CLI (`gh`):** Verified login with `gh auth status` and logged in with the active GitHub account (`asimmushtaq322`).
2. **Forked the repo:** Created a personal public fork at `https://github.com/asimmushtaq322/learn-mcp` (`gh repo fork panaversity/learn-mcp --clone=false`).
3. **Cloned locally and added `upstream`:**
   ```powershell
   git clone https://github.com/asimmushtaq322/learn-mcp.git d:\heckaton\learn-mcp
   git -C d:\heckaton\learn-mcp remote add upstream https://github.com/panaversity/learn-mcp.git
   ```
   - `origin` points to your fork (`asimmushtaq322/learn-mcp`).
   - `upstream` points to the original bootcamp repo (`panaversity/learn-mcp`) so you can sync updates later.

![Your fork, your computer, your commit](../assets/class-fork-and-step-loop-light.png)

---

### Step B — Check & Upgrade System Prerequisites
We verified all required tools before writing code:

| Tool | Before | Action Taken | Verified Version |
| --- | --- | --- | --- |
| **Node.js** | `v24.19.0` *(too old for MCP Inspector)* | Upgraded via `winget upgrade --id OpenJS.NodeJS.24 --source winget` | `v24.22.3` *(meets `24.22.1+`)* |
| **npm** | `11.17.0` | Updated automatically with Node.js | `11.19.1` |
| **Git** | `2.55.0.windows.3` | Already ready | `2.55.0.windows.3` |
| **GitHub CLI (`gh`)** | `2.98.0` | Re-authenticated | `2.98.0` |
| **Cloudflare CLI (`cf`)** | Not installed globally | Checked via `npx --yes cf --version` *(installed per step, never globally)* | `1.1.0` |

> **Why no root `npm install`?** This repo has no root `package.json`. Each `step-NN-*` folder is self-contained with its own `package.json`, `cloudflare.config.ts`, `tsconfig.json`, and `node_modules/`.

---

### Step C — Scaffold `step-01-hello-world/`
Because `step-01-hello-world/` already contained the bootcamp's `README.md` (which must never be edited), we generated Cloudflare's official `cf init` template in a temporary folder, inspected every file, and placed the project files into `step-01-hello-world/`:

- **`package.json`** — Named `learn-mcp-step-01` with scripts `dev`, `build`, `deploy`, `test` (`vp test --run`), and `typecheck` (`cf workers types && tsc`).
- **`cloudflare.config.ts`** — Named the Worker `learn-mcp-step-01`, pointed `entrypoint` at `./src/index.ts`, and set `compatibilityDate` to `"2026-12-12"` (UTC). No `nodejs_compat` flag is needed because Node.js compatibility is enabled by default for dates from `2026-08-04` onward.
- **`tsconfig.json`** — Configured strict TypeScript 7 (`noEmit: true`, `moduleResolution: "bundler"`, `isolatedModules: true`), included `.cloudflare/types`, and added `"node"` in `types` with `@types/node`.
- **`.gitignore`** — Excludes `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/`, `.dev.vars*`, and `.env*` so secrets and build artifacts are never pushed.
- **Installed dependencies:**
  ```powershell
  npm --prefix d:\heckaton\learn-mcp\step-01-hello-world install agents @modelcontextprotocol/server@2.4.0 zod@^4.0.0
  ```
  - Uses **`@modelcontextprotocol/server@2.4.0`** (MCP SDK v2, matching `agents`'s peer dependency — **never** v1 `@modelcontextprotocol/sdk`).

---

### Step D — Build the Stateless MCP Server (`src/index.ts`)
In [`src/index.ts`](./src/index.ts):
1. **One module-level handler:** `const mcpHandler = createMcpHandler(createServer, { route: "/mcp" })` is created once when the Worker starts. It holds **no** user or request data.
2. **Fresh server per request:** `createServer()` builds a **new `McpServer`** on every incoming HTTP call.
   - **Why this matters:** Cloudflare Workers run inside lightweight V8 **isolates** where one isolate handles many concurrent requests. If `McpServer` lived at module scope, concurrent users could share transport state and receive each other's responses.
3. **Tight Zod 4 schemas & annotations:** Both `greet` and `get_time` validate inputs with `z.object(...)`, return both human-readable `content` and machine-readable `structuredContent`, and set `annotations` (`readOnlyHint: true`).

![Isolates vs Containers](../assets/diagram-isolates-vs-containers-light.png)

---

### Step E — Typecheck, Test, and Build
We wrote 5 automated tests in [`test/index.test.ts`](./test/index.test.ts) using Vitest + `@cloudflare/vitest-plugin` (which runs inside Cloudflare's real `workerd` runtime):

1. Non-`/mcp` routes (`/`) return `404`.
2. `tools/list` returns both `greet` and `get_time`.
3. `greet` returns the greeting text and `structuredContent`.
4. `get_time` formats valid IANA timezones (`Asia/Karachi`) and returns a **recoverable error** (`isError: true`) for invalid ones (`Mars/Olympus`).
5. **20 concurrent `greet` calls** (`Promise.all`) all return their own exact matching names with zero cross-request leakage.

![The typecheck and test loop](../assets/diagram-typecheck-loop-light.png)

Commands & verified results:
- `npm run typecheck` (`cf workers types && tsc`) → **Passed (0 errors)**
- `npm test` (`vp test --run`) → **5 / 5 tests passed**
- `npm run build` (`cf build`) → **Passed (114 modules bundled)**

---

### Step F — Authenticate & Deploy to Cloudflare Workers
1. Ran `npx cf auth login` and approved the device login in the browser.
2. Activated the account's permanent `*.workers.dev` subdomain (`asimmushtaq322.workers.dev`) in the Cloudflare dashboard under **Workers & Pages**.
3. Ran `npm run deploy` (`cf deploy`), publishing the Worker to:
   **`https://learn-mcp-step-01.asimmushtaq322.workers.dev/mcp`**
4. Verified the live endpoint with a POST JSON-RPC call (`tools/call` → `greet`) and connected it in **ChatGPT**, confirming both `greet` and `get_time` work live:

![ChatGPT calling greet and get_time on the live Step 01 MCP server](./chatgpt.png)

---

## 3. Problems We Ran Into & How We Fixed Them

| # | Problem / Error | Why It Happened | How We Solved It |
| --- | --- | --- | --- |
| 1 | `gh auth status` failed (`The token in keyring is invalid`) | Stored GitHub CLI token had expired/become invalid | Re-authenticated with `gh auth login -h github.com` on account `asimmushtaq322` |
| 2 | `node --version` was `v24.19.0` | Bootcamp requires Node `24.22.1+` (MCP Inspector refuses older 24.x builds) | Upgraded via `winget upgrade --id OpenJS.NodeJS.24 --source winget` to `v24.22.3` |
| 3 | `cf init` only scaffolds a starter Worker in an empty directory | `step-01-hello-world/` already had the bootcamp `README.md` | Ran `cf init` in a temporary directory and copied the scaffold files without modifying `README.md` |
| 4 | 4 of 5 Vitest tests returned HTTP `403` on `http://localhost/mcp` | `createMcpHandler` validates the `Host` header for DNS-rebinding protection, and synthetic `fetch()` calls in tests lacked `Host: localhost` | Added `host: "localhost"` to the test helper's request headers in `test/index.test.ts` (all 5 tests passed) |
| 5 | `cf deploy` failed with `You need to register a workers.dev subdomain` and the CLI's `/workers/onboarding` link gave `404` | Brand-new Cloudflare account had no `*.workers.dev` subdomain yet, and Cloudflare moved onboarding to **Workers & Pages** | Opened **Workers & Pages** in the dashboard, used **Start with Hello World!** to activate `asimmushtaq322.workers.dev`, then re-ran `cf deploy` |
| 6 | Invalid timezone inputs could throw `RangeError` | `Intl.DateTimeFormat` throws on unknown IANA zone names | Wrapped formatting in `formatTimeForZone()` and returned `{ isError: true, content: [...] }` with suggested valid timezones so the AI model can recover |

---

## 4. Quick Command Reference (Run Inside `step-01-hello-world/`)

```powershell
cd d:\heckaton\learn-mcp\step-01-hello-world
npm install          # install dependencies
npm run typecheck    # generate Worker types and run tsc
npm test             # run all 5 Vitest tests in workerd
npm run dev          # run local MCP server for MCP Inspector
npx cf auth login    # sign in to Cloudflare (first time)
npm run deploy       # build and deploy to *.workers.dev
```

---

## 5. Reflection

- **What I learned:** _(please review/personalize)_ How a stateless remote MCP server works on Cloudflare Workers using `createMcpHandler` and a fresh `McpServer` per request so concurrent users never share state.
- **What was hard and how I got past it:** _(please review/personalize)_ Updating Node.js to `24.22.3`, fixing the `403` `Host` header check in local Vitest tests, and activating the `workers.dev` subdomain when Cloudflare's old onboarding link returned 404.
- **What I will learn next on my own:** _(please review/personalize)_ Testing this same deployed `/mcp` server in Claude (`claude.png`) and moving into Step 02 to build a multi-tool Notes server backed by Workers KV.

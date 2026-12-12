Live `/mcp` URL: https://learn-mcp-step-01.asimmushtaq322.workers.dev/mcp

# Step 01 Notes: Hello World Remote MCP Server (`learn-mcp-step-01`)

## What this server does

This Worker exposes a **stateless remote MCP server** at `/mcp` over Streamable HTTP (MCP spec `2026-07-28`) with two tools:

- **`greet`**: takes a required `name` string and returns a friendly greeting.
- **`get_time`**: takes an optional IANA `timezone` (defaults to `UTC`) and returns the current date and time, or a clear error message if the timezone is invalid.

### Why `McpServer` is created per request

In `src/index.ts`, `createMcpHandler(createServer, { route: "/mcp" })` is created once at module level, while `createServer()` builds a **new `McpServer`** on every request. One Cloudflare Worker isolate can serve many users concurrently—if a single `McpServer` lived at module level, concurrent requests would share transport/server state and could mix up responses between users.

## How to run, test, and deploy

Run all commands from inside `step-01-hello-world/`:

- **Install dependencies:** `npm install`
- **Typecheck (`cf workers types && tsc`):** `npm run typecheck`
- **Run tests (including 20 concurrent `greet` calls):** `npm test`
- **Start local dev server:** `npm run dev` (serves `/mcp` locally)
- **Inspect locally with MCP Inspector:** `npx @modelcontextprotocol/inspector` → connect using **Streamable HTTP** to the local `/mcp` URL printed by `npm run dev`
- **Sign in to Cloudflare (first time):** `npx cf auth login`
- **Deploy to Cloudflare Workers:** `npm run deploy` (or `npx cf deploy`)

## Reflection

- **What I learned:** _(write 1 sentence in your own words)_
- **What was hard and how I got past it:** _(write 1 sentence in your own words)_
- **What I will learn next on my own:** _(write 1 sentence in your own words)_

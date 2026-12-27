# Step 04 Notes: Adding Authorization with Better Auth and D1 (`learn-mcp-step-04`)

Live server: https://learn-mcp-step-04.asimmushtaq322.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___  
Project defence video (Milestone 1): _(Ready to add once recorded — covers live OAuth sign-in, 1 tool trace, verified-token tenant isolation, and CIMD/role enforcement)_

Welcome! These notes document **everything built, verified, troubleshot, and learned in Step 04** in plain, beginner-friendly language — including architecture diagrams, all 8 real technical errors & solutions, live ChatGPT + Cloudflare database proof, and our security review.

> [!NOTE]
> **Client Goal (Stockroom):** Stockroom sells to companies, not individuals. Every staff member must sign in over OAuth 2.1, belong to a company (tenant) with a role (`member` or `admin`), and see **only their own notes** (`org:<orgId>:user:<userId>:note:<noteId>`). Admins get access to `list_company_members`, while members receive `403 Forbidden`.

---

## 1. Visual Big Picture: How Step 04 Protects `/mcp`

Before Step 04, anyone with our `/mcp` URL could read or delete every note. Now, **two stores** and a **strict OAuth gatekeeper** protect every call:

```mermaid
flowchart LR
    U["AI Client\n(ChatGPT @04_auth / Claude)"] -->|"1. No token -> 401\nWWW-Authenticate"| GATE["requireMcpAuth()\n+ resolveRequestIdentity()"]
    U -->|"2. Sign in & Approve\n(/login + /consent)"| BA["Better Auth Server\nmcp + cimd + jwt + org"]
    BA <-->|"Auth Only"| D1[("Cloudflare D1\nlearn-mcp-step-04-auth\nuser, session, member,\noauthClient, jwks")]
    U -->|"3. POST /mcp\nBearer JWT"| GATE
    GATE -->|"Re-checks live role in D1\non EVERY request"| ALS["AsyncLocalStorage\n{ userId, orgId, role }"]
    ALS --> TOOLS["Tools & Resource\nlist/get/create/delete + note://{id}\n+ list_company_members"]
    TOOLS -->|"Key: org:<orgId>:user:<userId>:note:<id>"| KV[("Workers KV\nlearn-mcp-step-04-notes")]
```

### How One OAuth 2.1 + CIMD Sign-In Works End-to-End

```mermaid
sequenceDiagram
    participant C as ChatGPT / Claude / Client
    participant W as Worker (/mcp & /.well-known)
    participant BA as Better Auth + D1
    participant KV as Workers KV (env.NOTES)

    C->>W: POST /mcp (no Authorization header)
    W-->>C: 401 Unauthorized + WWW-Authenticate (resource_metadata=...)
    C->>W: GET /.well-known/oauth-protected-resource/mcp & /oauth-authorization-server
    W-->>C: Metadata (client_id_metadata_document_supported: true)
    C->>BA: /api/auth/oauth2/authorize (client_id = https://chatgpt.com/oauth/client.json)
    BA->>W: fetchClientMetadataResource (blocks 301-308 redirects, allows 304)
    BA-->>C: Redirect -> /login -> Create Account (auto personal org + admin) -> /consent
    C->>BA: Approve Consent -> Exchange Code for JWT (aud: .../mcp, claim: orgId)
    C->>W: POST /mcp (Bearer JWT -> create_note / list_company_members)
    W->>D1: Re-check member role for (userId, orgId)
    W->>KV: Save under org:<orgId>:user:<userId>:note:<id>
    W-->>C: Tool result scoped strictly to caller
```

![The Agent Factory Stack — Step 04 adds Better Auth and Cloudflare D1](../assets/diagram-agent-factory-stack-light.png)

---

## 2. What I Built & How Everything Works (`step-04-auth/`)

| Component | File | What It Does & Why |
| --- | --- | --- |
| **Worker Config** | [`cloudflare.config.ts`](./cloudflare.config.ts) | Names Worker `learn-mcp-step-04`; binds dedicated KV `NOTES` (`b0677e92334b4475bc189eea9ace38fb`), D1 `DB` (`9cc8a4bc-a363-4830-a502-7a7a81856070`), `BETTER_AUTH_URL`, and secret `BETTER_AUTH_SECRET`. |
| **Better Auth Config** | [`src/auth.ts`](./src/auth.ts) | Wires `mcp()` from `@better-auth/mcp` (the OAuth server — without duplicating `oauthProvider()`), `cimd()` from `@better-auth/cimd` (`metadataProfile: "mcp-2026-07-28"`), `jwt()`, and `organization()`. Auto-creates a personal company (`admin` role) on first sign-up and embeds `orgId` into access tokens. |
| **Safe CIMD Fetcher** | [`src/cimd-fetch.ts`](./src/cimd-fetch.ts) | Workers-native `fetchClientMetadataResource`: permits HTTPS public hosts only (blocks loopback/private/metadata IPs via `classifyHost`), forces `redirect: "manual"`, refuses `301/302/303/307/308` redirects, and lets `304 Not Modified` pass for `If-None-Match` cache revalidation. |
| **Per-Request Context** | [`src/auth-context.ts`](./src/auth-context.ts) | Uses `node:async_hooks` `AsyncLocalStorage` so concurrent Worker requests never share caller identity across isolates. |
| **Auth HTML Pages** | [`src/pages.ts`](./src/pages.ts) | Built-in `/login` (Sign In / Create Account tabs) and `/consent` (shows client ID, requested scopes, and active company) served with `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, and `X-Content-Type-Options: nosniff`. |
| **Scoped KV Store** | [`src/notes.ts`](./src/notes.ts) | Changes every KV key to `org:${orgId}:user:${userId}:note:${noteId}` using verified token identity only. |
| **Protected MCP Server** | [`src/index.ts`](./src/index.ts) | Serves root `/.well-known/*` discovery endpoints, passes `OPTIONS` preflight cleanly, protects `/mcp` with `requireMcpAuth()`, re-queries D1 `member` table on every request, scopes all 4 Notes tools + `note://{id}` resource, and adds admin-only `list_company_members`. |
| **D1 Migrations** | [`migrations/0001_better_auth.sql`](./migrations/0001_better_auth.sql) | 13 SQLite tables generated via `npx auth generate --config better-auth.config.ts` and applied (`✅`) to both `--local` and remote D1. |
| **Tests & Security Specs** | [`test/index.test.ts`](./test/index.test.ts) | `workerd` integration tests covering `401` + well-known discovery, full OAuth PKCE flow, cross-org/cross-user note isolation, `member` `403` denial on `list_company_members`, instant revocation on member deletion, and CIMD `301–308`/`304`/SSRF checks. |

### Commands (inside `step-04-auth/`)

```powershell
cd d:\heckaton\learn-mcp\step-04-auth
npm install                                                  # install dependencies
npx cf d1 migrations apply 9cc8a4bc-a363-4830-a502-7a7a81856070 --local --dir migrations
npx cf d1 migrations apply 9cc8a4bc-a363-4830-a502-7a7a81856070 --dir migrations
npm run typecheck                                            # Passed (0 errors)
npm test                                                     # 3 / 3 passed in workerd
npm run build                                                # Passed (784 modules bundled)
npx cf deploy --secrets-file .dev.vars.prod                  # First deploy with encrypted secret
npx cf workers secrets update BETTER_AUTH_SECRET --type secret_text  # Subsequent secret rotations
```

![Milestone 1 concludes at Class 3 / Step 04](../assets/class-milestones-light.png)

---

## 3. My Decisions & Security Review

### 1. Client Registration: CIMD Preferred, DCR as Fallback
- **ChatGPT** uses **Client ID Metadata Documents (CIMD)** (`https://chatgpt.com/oauth/client.json`), fetched and verified via `createCimdFetcher()` on the deployed Worker. (Testing ChatGPT against `npm run dev` can hit a bot-check `403` on `chatgpt.com/oauth/client.json`, whereas the deployed Cloudflare Worker fetches it cleanly.)
- **Dynamic Client Registration (DCR)** (`allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`, `clientRegistrationDefaultApplicationType: "infer"`) stays enabled as the spec-allowed fallback for older/native MCP clients.

### 2. Two Separate Stores: Why D1 Holds Auth Data Only
- **Cloudflare D1 (`learn-mcp-step-04-auth`)** holds **only** identity records (`user`, `session`, `organization`, `member`, `invitation`, `jwks`, `oauthClient`, `oauthResource`, `oauthConsent`, `oauthAccessToken`, `oauthRefreshToken`).
- Keeping auth data separate from business records (Notes in KV now, Neon Postgres from Step 05 onward) prevents schema migrations or mistakes in business logic from exposing sign-in tables.

### 3. Security Checklist Verified
- **Audience Validation:** `requireMcpAuth(auth, ..., { resource: "https://learn-mcp-step-04.asimmushtaq322.workers.dev/mcp" })` strictly enforces RFC 8707 `aud`, issuer, signature, and expiry.
- **Zero-Trust Tenant Resolution:** `orgId` and `userId` are read exclusively from the verified JWT payload (`claims.sub`, `claims.orgId`), **never** from tool arguments. Membership and role are re-checked in D1 `member` on every call so removals or demotions take effect immediately.
- **CIMD Redirect & SSRF Defense:** Verified by unit test that `createCimdFetcher` rejects `301`, `302`, `303`, `307`, `308`, blocks `http://`, credentials, loopback (`127.0.0.1`), and cloud metadata IPs (`169.254.169.254`), while passing `304 Not Modified`.
- **Clickjacking & Secrets:** `/login` and `/consent` send `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`. Production `BETTER_AUTH_SECRET` lives only in Cloudflare Secrets (never in chat or Git); local dev secrets live in git-ignored `.dev.vars`, with only [`.dev.vars.example`](./.dev.vars.example) committed.

### 4. Optional SSO vs. Enterprise-Managed Authorization (Architecture Note)
- **Interactive Company SSO (`@better-auth/sso`):** Lets enterprise staff sign in via their company's OIDC or SAML identity provider (Okta, Microsoft Entra) when connecting Claude/ChatGPT. SSO answers *"who is this user?"* — Better Auth + your server still enforce company membership (`organization` / `member`) and per-tool authorization.
- **Enterprise-Managed Authorization (`ID-JAG`):** Differs from browser SSO by removing per-user consent clicks — an IT admin pre-authorizes the MCP server once, and the company's IdP issues an Identity Assertion Authorization Grant (`ID-JAG`). To accept an `ID-JAG`, our auth server would verify the JWT signature against the IdP's published JWKS keys, validate `iss`, `aud`, and `exp`, map `sub` (and verified `email`) to our local user & organization, and mint our own scoped access token (`aud: .../mcp`).

---

## 4. All 8 Errors / Issues Encountered & Verified Resolutions

| # | Error / Issue Encountered | Root Cause & How We Resolved It |
| --- | --- | --- |
| **1** | `@better-auth/cimd/node` incompatibility + redirect safety check | `node.mjs` depends on Node `dns`/`https` lookups. Wrote Workers-native [`src/cimd-fetch.ts`](./src/cimd-fetch.ts) using `fetch(..., { redirect: "manual" })`, rejecting `301`/`302`/`303`/`307`/`308` redirects, allowing `304 Not Modified`, and blocking non-public hosts. |
| **2** | `npx auth generate` failed (`Only kysely adapter is supported` & `Cannot read properties of undefined (reading 'changes')`) | Without a live DB driver, Better Auth CLI fell back to memory/stub errors during schema introspection. Created [`better-auth.config.ts`](./better-auth.config.ts) with an empty Node 24 `node:sqlite` (`DatabaseSync(":memory:")`) D1 shim returning `{ results, success: true, meta: { changes, last_row_id } }`, generating [`migrations/0001_better_auth.sql`](./migrations/0001_better_auth.sql) cleanly. |
| **3** | `npm run typecheck` failed with `TS2307: Cannot find module '../migrations/0001_better_auth.sql?raw'` | TypeScript didn't know Vite's `?raw` asset suffix. Added [`src/env.d.ts`](./src/env.d.ts) (`declare module "*?raw"`) -> `0` typecheck errors. |
| **4** | `npm test` failed with `Test timed out in 5000ms` | Cold-booting the 784-module Better Auth bundle in `workerd` took ~6.5s on the first test. Set `{ timeout: 20_000 }` on integration specs in [`test/index.test.ts`](./test/index.test.ts) -> `3/3` tests pass reliably. |
| **5** | `POST /mcp` test returned `403 Missing Host header` + preflight `OPTIONS` risk | Synthetic `exports.default.fetch()` calls inside `workerd` omit the `Host` header, and `OPTIONS` preflight hit `requireMcpAuth` (`401`). Added `host: new URL(base).host` in `postMcpAuthed` and routed `OPTIONS /mcp` to `mcpHandler` before auth checks. |
| **6** | First `npm run deploy` failed (`BETTER_AUTH_SECRET not set` / `This Worker does not exist yet`) | `cf workers secrets update` cannot set secrets on a brand-new Worker before its initial upload. Generated a 64-char CSPRNG secret in local PowerShell into git-ignored `.dev.vars.prod`, deployed with `npx cf deploy --secrets-file .dev.vars.prod`, and immediately deleted `.dev.vars.prod`. |
| **7** | `git merge --ff-only`, `npx --prefix cf`, and `cf d1 query --command` CLI errors | Diverged fork commits required `git merge upstream/main --no-edit`; Cloudflare CLI `cf` requires running inside the step directory (`Set-Location`); `cf d1 query` uses `--sql` rather than Wrangler's legacy `--command`. |
| **8** | Privacy exposure of personal email in live ChatGPT screenshot | ChatGPT's `list_company_members` output showed personal email in the directory card. Masked the email pixel strip cleanly (`[email hidden]`) and cropped [`chatgpt.png`](./chatgpt.png) before committing. |

---

## 5. Live Testing Proof (ChatGPT + Cloudflare D1 & KV)

- **ChatGPT (`04_auth` custom OAuth MCP connector):** Connected to `https://learn-mcp-step-04.asimmushtaq322.workers.dev/mcp`, registered via Better Auth CIMD (`oauthClients = 1` in D1), created personal organization **`org_35010885234f`** (`"asim mushtaq's Company"`) with role **`admin`**, saved note **`75a733f0`** (`Karachi Foods`, `pricing`, `"Q1 Bulk Rate"`), listed saved notes, and ran `list_company_members`:

![ChatGPT connected over OAuth 2.1 to learn-mcp-step-04](./chatgpt.png)

- **Verified directly in Production Cloudflare KV & D1:**
  - **KV Key (`b0677e92334b4475bc189eea9ace38fb`):** `org:org_35010885234f:user:kQx8CB22crO9RzTN6KnaLSyya7mvrjDN:note:75a733f0`
  - **D1 Records (`9cc8a4bc-a363-4830-a502-7a7a81856070`):** Organization `org_35010885234f`, Member role `admin`, CIMD client registered (`oauthClients = 1`).
- **Claude (`claude.ai` / Claude Desktop):** Not captured in this run because no Claude subscription was available on this account; full OAuth 2.1 discovery, `401` challenge, PKCE token issuance, multi-tenant key isolation, member `403` enforcement, and instant membership revocation are also verified by our `3/3` automated `workerd` integration suite in [`test/index.test.ts`](./test/index.test.ts).

---

## 6. Commit & Tag Workflow

![Your fork, your computer, your commit](../assets/class-fork-and-step-loop-light.png)

All changes inside `step-04-auth/` (excluding `node_modules/`, `.cloudflare/`, `dist/`, `.dev.vars`, and `.dev.vars.prod`) are committed on `main`, tagged **`step-04-done`**, and pushed to `origin`.

---

## 7. Practice

_(Complete the 15 case-based & scenario questions at `https://panaversity.github.io/learn-mcp/practice/step-04.html` or in `step-04-auth/README.md`, then record `Practice: 1 ..., 2 ...` here.)_

---

## 8. Reflection

- **What I learned:** How OAuth 2.1 + CIMD works end-to-end on MCP servers (`401` `WWW-Authenticate` discovery -> `/login` + `/consent` -> audience-bound JWT), how Better Auth pairs with Cloudflare D1 for identity while keeping tenant business notes strictly scoped (`org:<orgId>:user:<userId>:note:<noteId>`), and why roles must be re-checked in D1 on every call.
- **What was hard, and how I got past it:** Generating Better Auth D1 SQL migrations without a live SQLite engine (`better-auth.config.ts` using Node 24 `node:sqlite`), writing a Workers-safe CIMD fetcher blocking `301–308` redirects while preserving `304`, passing `Host`/`OPTIONS` cleanly in `workerd`, and supplying `BETTER_AUTH_SECRET` securely on first deploy via git-ignored `--secrets-file`.
- **What I will learn next on my own:** Moving Stockroom's business records out of Workers KV into relational **Neon Postgres** (`step-05-relational-databases`) using 1NF–3NF schema design, numbered SQL migrations, and read-only SQL schema inspection tools while keeping D1 strictly for auth.

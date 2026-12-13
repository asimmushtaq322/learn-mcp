# Good vs. Bad MCP Tool Design (Step 02 Comparison)

In an MCP server, **the AI model never reads your TypeScript code**. It only sees each tool's **name**, **description**, **input/output schema**, and **annotations**. This comparison contrasts the unregistered bad example in [`src/bad-tool-example.ts`](./src/bad-tool-example.ts) with our production tools in [`src/index.ts`](./src/index.ts).

| Area | Bad Design (`manage_data`) | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why Good Design Wins |
| --- | --- | --- | --- |
| **Tool Name** | `manage_data` | `list_notes`, `get_note`, `create_note`, `delete_note` | Clients like `claude.ai` search tool names for words from the user's request ("create a note", "list notes"). |
| **Description** | `"Manage stuff"` | Plain-English purpose + **when to use** each tool | The model picks the right tool on the first try instead of guessing. |
| **Granularity & Safety** | One tool mixes reads, creates, and deletes | Separate tools with explicit `annotations` (`readOnlyHint`, `destructiveHint`) | Hosts can auto-allow `list_notes` while asking the user for confirmation before `delete_note`. |
| **Input Schema** | `action: z.string()`, `payload: z.record(..., z.any())` | Tight **Zod 4** schemas with required fields, length limits, and `z.enum(['call', 'follow-up', 'pricing', 'general'])` | Bad values fail immediately at the boundary before hitting storage; the model sees valid options in the schema. |
| **Response Shape** | Raw JSON string or bare ID | Short human summary in `content` **plus** typed `structuredContent` (`outputSchema`) | Both humans/models and downstream UI widgets get clean data without brittle parsing. |
| **Error Handling** | Returns `{"error":"ERR_404"}` as a normal text reply | Returns `{ isError: true }` explaining what failed and suggesting `list_notes` | The model recovers automatically instead of telling the user "the server is broken." |
| **State Storage** | Module-level `new Map()` | **Cloudflare Workers KV** (`env.NOTES`) | Notes survive across Worker copies/isolates instead of vanishing between requests. |

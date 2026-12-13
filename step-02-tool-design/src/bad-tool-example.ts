import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * TEACHING EXAMPLE ONLY — NOT REGISTERED ON THE LIVE SERVER.
 *
 * This file shows common tool-design mistakes so you can compare them against
 * the four well-designed tools in src/index.ts.
 *
 * Mistakes packed into this one tool:
 * 1. In-memory Map: lost whenever Cloudflare starts a new Worker isolate.
 * 2. Vague name ("manage_data") and useless description ("Manage stuff"):
 *    clients that search tools by user words will rarely match or pick it.
 * 3. Combines read + write + delete into one tool: hosts cannot mark reads
 *    as safe (`readOnlyHint`) while warning users on deletes (`destructiveHint`).
 * 4. Loose schema (`action: z.string()`, `payload: z.record(z.string(), z.any())`):
 *    models guess field names and fail deep inside the handler.
 * 5. Opaque error ("ERR_404") and no structuredContent.
 */
const inMemoryNotes = new Map<string, Record<string, unknown>>();

export function registerBadToolExample(server: McpServer): void {
	server.registerTool(
		"manage_data",
		{
			description: "Manage stuff",
			inputSchema: z.object({
				action: z.string(),
				id: z.string().optional(),
				payload: z.record(z.string(), z.any()).optional(),
			}),
		},
		async ({ action, id, payload }) => {
			if (action === "add" && payload) {
				const noteId = String(Date.now());
				inMemoryNotes.set(noteId, payload);
				return { content: [{ type: "text", text: noteId }] };
			}

			if (action === "get" && id) {
				const found = inMemoryNotes.get(id);
				if (!found) {
					return { content: [{ type: "text", text: '{"error":"ERR_404"}' }] };
				}
				return {
					content: [{ type: "text", text: JSON.stringify(found) }],
				};
			}

			return { content: [{ type: "text", text: "bad action" }] };
		},
	);
}

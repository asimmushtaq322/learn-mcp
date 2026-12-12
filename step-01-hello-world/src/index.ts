import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const GreetInputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, "Name is required")
		.max(100, "Name must be 100 characters or fewer")
		.describe("The person's name to greet"),
});

const GreetOutputSchema = z.object({
	greeting: z.string(),
});

const GetTimeInputSchema = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"Optional IANA timezone name (for example 'Asia/Karachi' or 'America/New_York'). Defaults to 'UTC'.",
		),
});

const GetTimeOutputSchema = z.object({
	timezone: z.string(),
	formattedTime: z.string(),
	isoUtc: z.string(),
});

/**
 * Format the current date and time in the requested IANA timezone.
 * Returns null if the timezone identifier is invalid so the tool can
 * return a clear, recoverable error instead of throwing.
 */
function formatTimeForZone(timezone: string): string | null {
	try {
		return new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			dateStyle: "full",
			timeStyle: "long",
		}).format(new Date());
	} catch {
		return null;
	}
}

/**
 * Factory called once per HTTP request.
 * Returning a fresh McpServer instance ensures concurrent requests inside the
 * same Worker isolate never share transport or per-request state.
 */
function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet Someone",
			description:
				"Return a friendly greeting for a person by name. Use this whenever the user asks to greet someone or say hello.",
			inputSchema: GreetInputSchema,
			outputSchema: GreetOutputSchema,
			annotations: {
				readOnlyHint: true,
				idempotentHint: true,
			},
		},
		async ({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom's remote MCP server.`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get Current Time",
			description:
				"Return the current date and time in UTC or in a specific IANA timezone (e.g. 'Asia/Karachi', 'Europe/London'). Use this when the user asks what time it is.",
			inputSchema: GetTimeInputSchema,
			outputSchema: GetTimeOutputSchema,
			annotations: {
				readOnlyHint: true,
				idempotentHint: false,
			},
		},
		async ({ timezone }) => {
			const targetZone = timezone ?? "UTC";
			const formattedTime = formatTimeForZone(targetZone);

			if (!formattedTime) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Unknown IANA timezone "${targetZone}". Try a standard identifier like "UTC", "Asia/Karachi", or "America/New_York".`,
						},
					],
				};
			}

			const output = {
				timezone: targetZone,
				formattedTime,
				isoUtc: new Date().toISOString(),
			};

			return {
				content: [
					{
						type: "text",
						text: `Current time in ${targetZone}: ${formattedTime}`,
					},
				],
				structuredContent: output,
			};
		},
	);

	return server;
}

// Create the stateless handler once at module scope; it invokes createServer()
// on every incoming request to /mcp without keeping session state in memory.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx): Promise<Response> {
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;

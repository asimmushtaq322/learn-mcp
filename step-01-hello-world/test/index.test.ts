import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

interface JsonRpcResult {
	jsonrpc: string;
	id: number | string | null;
	result?: Record<string, unknown>;
	error?: { code: number; message: string };
}

async function postMcp(
	method: string,
	params: Record<string, unknown> = {},
	id: number | string = 1,
): Promise<JsonRpcResult> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params,
		}),
	});

	if (response.status !== 200) {
		throw new Error(`Unexpected status ${response.status}: ${await response.text()}`);
	}
	const contentType = response.headers.get("content-type") ?? "";

	if (contentType.includes("text/event-stream")) {
		const raw = await response.text();
		const dataLine = raw
			.split("\n")
			.find((line) => line.startsWith("data: "));
		if (!dataLine) {
			throw new Error(`Expected SSE data line in response: ${raw}`);
		}
		return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResult;
	}

	return (await response.json()) as JsonRpcResult;
}

describe("learn-mcp-step-01 remote MCP server", () => {
	it("returns 404 for non-/mcp routes", async () => {
		const response = await exports.default.fetch("http://localhost/");
		expect(response.status).toBe(404);
	});

	it("lists greet and get_time tools", async () => {
		const payload = await postMcp("tools/list", {}, 1);
		const tools = payload.result?.tools as Array<{ name: string }>;
		expect(tools.map((t) => t.name)).toEqual(["greet", "get_time"]);
	});

	it("greets a user and returns structured content", async () => {
		const payload = await postMcp(
			"tools/call",
			{ name: "greet", arguments: { name: "Asim" } },
			2,
		);
		const result = payload.result as {
			content: Array<{ type: string; text: string }>;
			structuredContent: { greeting: string };
		};
		expect(result.content[0]?.text).toContain("Hello, Asim!");
		expect(result.structuredContent.greeting).toContain("Hello, Asim!");
	});

	it("returns current time for a valid timezone and a clear error for an invalid one", async () => {
		const validPayload = await postMcp(
			"tools/call",
			{ name: "get_time", arguments: { timezone: "Asia/Karachi" } },
			3,
		);
		const validResult = validPayload.result as {
			isError?: boolean;
			structuredContent: { timezone: string; formattedTime: string };
		};
		expect(validResult.isError).toBeFalsy();
		expect(validResult.structuredContent.timezone).toBe("Asia/Karachi");
		expect(validResult.structuredContent.formattedTime.length).toBeGreaterThan(0);

		const invalidPayload = await postMcp(
			"tools/call",
			{ name: "get_time", arguments: { timezone: "Mars/Olympus" } },
			4,
		);
		const invalidResult = invalidPayload.result as {
			isError?: boolean;
			content: Array<{ type: string; text: string }>;
		};
		expect(invalidResult.isError).toBe(true);
		expect(invalidResult.content[0]?.text).toContain("Unknown IANA timezone");
	});

	it("handles 20 concurrent greet calls without mixing state across requests", async () => {
		const names = Array.from({ length: 20 }, (_, index) => `Learner-${index + 1}`);

		const responses = await Promise.all(
			names.map((name, index) =>
				postMcp("tools/call", { name: "greet", arguments: { name } }, index + 100),
			),
		);

		responses.forEach((payload, index) => {
			const expectedName = names[index];
			const result = payload.result as {
				content: Array<{ type: string; text: string }>;
				structuredContent: { greeting: string };
			};
			expect(result.content[0]?.text).toContain(`Hello, ${expectedName}!`);
			expect(result.structuredContent.greeting).toContain(`Hello, ${expectedName}!`);
		});
	});
});

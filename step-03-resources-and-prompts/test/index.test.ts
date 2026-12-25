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
		throw new Error(
			`Unexpected status ${response.status}: ${await response.text()}`,
		);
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

describe("learn-mcp-step-03 resources, prompts, and tools", () => {
	it("advertises tools, resources (with listChanged), and prompts", async () => {
		const toolsPayload = await postMcp("tools/list", {}, 1);
		const tools = toolsPayload.result?.tools as Array<{ name: string }>;
		expect(tools.map((t) => t.name)).toEqual([
			"list_notes",
			"get_note",
			"create_note",
			"delete_note",
		]);

		const templatesPayload = await postMcp("resources/templates/list", {}, 2);
		const templates = templatesPayload.result?.resourceTemplates as Array<{
			uriTemplate: string;
		}>;
		expect(templates.some((t) => t.uriTemplate === "note://{id}")).toBe(true);

		const promptsPayload = await postMcp("prompts/list", {}, 3);
		const prompts = promptsPayload.result?.prompts as Array<{ name: string }>;
		expect(prompts.map((p) => p.name)).toContain("summarize_notes");
	});

	it("publishes created notes as note://{id} resources and reads them back", async () => {
		const createdPayload = await postMcp(
			"tools/call",
			{
				name: "create_note",
				arguments: {
					account: "Lahore Traders",
					category: "pricing",
					title: "Q1 bulk pricing",
					body: "Requested tiered discount for 500 cases next Monday.",
				},
			},
			10,
		);
		const created = createdPayload.result as {
			structuredContent: { note: { id: string } };
		};
		const noteId = created.structuredContent.note.id;
		const expectedUri = `note://${noteId}`;

		const listRes = await postMcp("resources/list", {}, 11);
		const resources = listRes.result?.resources as Array<{
			uri: string;
			name: string;
		}>;
		expect(resources.some((r) => r.uri === expectedUri)).toBe(true);

		const readRes = await postMcp("resources/read", { uri: expectedUri }, 12);
		const contents = readRes.result?.contents as Array<{
			uri: string;
			text: string;
		}>;
		expect(contents[0]?.uri).toBe(expectedUri);
		expect(contents[0]?.text).toContain("Lahore Traders");
		expect(contents[0]?.text).toContain("500 cases");

		// Clean up note and verify reading a deleted/missing resource returns an error
		await postMcp("tools/call", { name: "delete_note", arguments: { id: noteId } }, 13);

		const missingBody = await postMcp("resources/read", { uri: expectedUri }, 14);
		expect(missingBody.error).toBeDefined();
	});

	it("returns summarize_notes prompt messages with and without tag argument", async () => {
		const withoutTag = await postMcp(
			"prompts/get",
			{ name: "summarize_notes", arguments: {} },
			20,
		);
		const msgs1 = withoutTag.result?.messages as Array<{
			role: string;
			content: { text: string };
		}>;
		expect(msgs1[0]?.role).toBe("user");
		expect(msgs1[0]?.content.text).toContain("list_notes");

		const withTag = await postMcp(
			"prompts/get",
			{ name: "summarize_notes", arguments: { tag: "pricing" } },
			21,
		);
		const msgs2 = withTag.result?.messages as Array<{
			content: { text: string };
		}>;
		expect(msgs2[0]?.content.text).toContain('"pricing"');
	});

	it("accepts subscriptions/listen for resourcesListChanged and acknowledges the capability", async () => {
		const controller = new AbortController();
		const listenResponse = await exports.default.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "text/event-stream, application/json",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 30,
				method: "subscriptions/listen",
				params: {
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientCapabilities": {},
						"io.modelcontextprotocol/clientInfo": {
							name: "vitest-client",
							version: "1.0.0",
						},
					},
					notifications: {
						resourcesListChanged: true,
					},
				},
			}),
			signal: controller.signal,
		});

		if (listenResponse.status !== 200) {
			throw new Error(
				`Expected 200 from subscriptions/listen, got ${listenResponse.status}: ${await listenResponse.text()}`,
			);
		}
		expect(listenResponse.status).toBe(200);
		expect(listenResponse.headers.get("content-type")).toContain(
			"text/event-stream",
		);

		const reader = listenResponse.body?.getReader();
		expect(reader).toBeDefined();

		const decoder = new TextDecoder();
		let buffer = "";

		// Read the initial subscriptions/acknowledged frame confirming resourcesListChanged
		while (!buffer.includes("notifications/subscriptions/acknowledged")) {
			const chunk = await reader!.read();
			if (chunk.done) break;
			buffer += decoder.decode(chunk.value, { stream: true });
		}
		expect(buffer).toContain("notifications/subscriptions/acknowledged");
		expect(buffer).toContain('"resourcesListChanged":true');

		controller.abort();
		await reader?.cancel().catch(() => {});
	});
});

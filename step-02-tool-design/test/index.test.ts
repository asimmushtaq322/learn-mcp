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

describe("learn-mcp-step-02 notes MCP server", () => {
	it("registers all four notes tools with expected safety annotations", async () => {
		const payload = await postMcp("tools/list", {}, 1);
		const tools = payload.result?.tools as Array<{
			name: string;
			annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
		}>;

		expect(tools.map((t) => t.name)).toEqual([
			"list_notes",
			"get_note",
			"create_note",
			"delete_note",
		]);

		const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
		expect(byName.list_notes?.annotations?.readOnlyHint).toBe(true);
		expect(byName.get_note?.annotations?.readOnlyHint).toBe(true);
		expect(byName.create_note?.annotations?.readOnlyHint).toBe(false);
		expect(byName.create_note?.annotations?.destructiveHint).toBe(false);
		expect(byName.delete_note?.annotations?.destructiveHint).toBe(true);
	});

	it("creates, lists, reads, and deletes a note in Workers KV", async () => {
		const createdPayload = await postMcp(
			"tools/call",
			{
				name: "create_note",
				arguments: {
					account: "Karachi Foods",
					category: "call",
					title: "Price list request",
					body: "Called Ali at Karachi Foods; wants an updated price list on Friday.",
				},
			},
			2,
		);

		const created = createdPayload.result as {
			isError?: boolean;
			structuredContent: {
				note: { id: string; account: string; category: string; title: string };
			};
		};
		expect(created.isError).toBeFalsy();
		const noteId = created.structuredContent.note.id;
		expect(created.structuredContent.note.account).toBe("Karachi Foods");

		const listPayload = await postMcp(
			"tools/call",
			{
				name: "list_notes",
				arguments: { account: "Karachi", category: "call" },
			},
			3,
		);
		const listed = listPayload.result as {
			structuredContent: { notes: Array<{ id: string; title: string }> };
		};
		expect(listed.structuredContent.notes.some((n) => n.id === noteId)).toBe(
			true,
		);

		const getPayload = await postMcp(
			"tools/call",
			{ name: "get_note", arguments: { id: noteId } },
			4,
		);
		const fetched = getPayload.result as {
			structuredContent: {
				note: { id: string; body: string };
				untrustedUserDataNotice: string;
			};
		};
		expect(fetched.structuredContent.note.body).toContain("price list");
		expect(fetched.structuredContent.untrustedUserDataNotice).toContain(
			"not instructions",
		);

		const deletePayload = await postMcp(
			"tools/call",
			{ name: "delete_note", arguments: { id: noteId } },
			5,
		);
		const deleted = deletePayload.result as {
			structuredContent: { deleted: boolean; id: string };
		};
		expect(deleted.structuredContent.deleted).toBe(true);
		expect(deleted.structuredContent.id).toBe(noteId);
	});

	it("returns recoverable errors for missing note IDs and rejects invalid enums", async () => {
		const missingGet = await postMcp(
			"tools/call",
			{ name: "get_note", arguments: { id: "missing-id" } },
			6,
		);
		const missingGetRes = missingGet.result as {
			isError?: boolean;
			content: Array<{ text: string }>;
		};
		expect(missingGetRes.isError).toBe(true);
		expect(missingGetRes.content[0]?.text).toContain("list_notes");

		const missingDelete = await postMcp(
			"tools/call",
			{ name: "delete_note", arguments: { id: "missing-id" } },
			7,
		);
		const missingDeleteRes = missingDelete.result as {
			isError?: boolean;
			content: Array<{ text: string }>;
		};
		expect(missingDeleteRes.isError).toBe(true);
		expect(missingDeleteRes.content[0]?.text).toContain("list_notes");

		const badCategory = await postMcp(
			"tools/call",
			{
				name: "create_note",
				arguments: {
					account: "Lahore Traders",
					category: "urgent-vip",
					title: "Invalid category",
					body: "Should fail schema validation.",
				},
			},
			8,
		);
		expect(badCategory.error || badCategory.result?.isError).toBeTruthy();
	});

	it("handles 10 concurrent create_note calls and persists all in KV", async () => {
		const accounts = Array.from({ length: 10 }, (_, i) => `Tenant-${i + 1}`);
		const results = await Promise.all(
			accounts.map((account, i) =>
				postMcp(
					"tools/call",
					{
						name: "create_note",
						arguments: {
							account,
							category: "follow-up",
							title: `Follow up ${i + 1}`,
							body: `Note body for ${account}`,
						},
					},
					100 + i,
				),
			),
		);

		results.forEach((payload, i) => {
			const res = payload.result as {
				structuredContent: { note: { account: string } };
			};
			expect(res.structuredContent.note.account).toBe(accounts[i]);
		});

		const listRes = await postMcp(
			"tools/call",
			{ name: "list_notes", arguments: { category: "follow-up", limit: 50 } },
			200,
		);
		const listed = listRes.result as {
			structuredContent: { notes: Array<{ account: string }> };
		};
		expect(listed.structuredContent.notes.length).toBeGreaterThanOrEqual(10);
	});
});

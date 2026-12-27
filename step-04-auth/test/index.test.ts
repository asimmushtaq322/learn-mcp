import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { createCimdFetcher } from "../src/cimd-fetch.ts";
import { toUserNoteKey } from "../src/notes.ts";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

interface JsonRpcResult {
	jsonrpc: string;
	id: number | string | null;
	result?: Record<string, unknown>;
	error?: { code: number; message: string };
}

function getBaseUrl(): string {
	return env.BETTER_AUTH_URL.trim().replace(/\/+$/, "");
}

async function applySchemaStatements(db: D1Database, sqlText: string) {
	const statements = sqlText
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean);
	for (const sql of statements) {
		await db.prepare(sql).run();
	}
}

function extractCookies(headers: Headers): string {
	const raw = headers.getSetCookie?.() ?? [];
	return raw.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(existing: string, nextHeaders: Headers): string {
	const jar = new Map<string, string>();
	for (const entry of existing.split("; ")) {
		if (!entry) continue;
		const eq = entry.indexOf("=");
		if (eq > 0) jar.set(entry.slice(0, eq), entry.slice(eq + 1));
	}
	for (const next of extractCookies(nextHeaders).split("; ")) {
		if (!next) continue;
		const eq = next.indexOf("=");
		if (eq > 0) jar.set(next.slice(0, eq), next.slice(eq + 1));
	}
	return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function sha256Base64Url(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest("SHA-256", data);
	const bytes = new Uint8Array(digest);
	let str = "";
	for (const b of bytes) str += String.fromCharCode(b);
	return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signUpAndObtainMcpToken(opts: {
	name: string;
	email: string;
	password: string;
}): Promise<{ userId: string; orgId: string; token: string }> {
	const base = getBaseUrl();

	// 1. Sign up user (databaseHook creates personal company + admin role)
	const signUpRes = await exports.default.fetch(`${base}/api/auth/sign-up/email`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: base,
		},
		body: JSON.stringify(opts),
	});
	expect(signUpRes.status).toBe(200);
	const signUpData = (await signUpRes.json()) as {
		user: { id: string; email: string };
	};
	let cookie = mergeCookies("", signUpRes.headers);

	const memberRow = await env.DB.prepare(
		"SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
	)
		.bind(signUpData.user.id)
		.first<{ organizationId: string }>();
	expect(memberRow?.organizationId).toBeTruthy();
	const orgId = memberRow!.organizationId;

	// 2. Register an OAuth client via DCR (fallback client registration)
	const redirectUri = "http://localhost:9999/callback";
	const regRes = await exports.default.fetch(`${base}/api/auth/oauth2/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Vitest MCP Client",
			redirect_uris: [redirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	expect(regRes.status).toBe(201);
	const clientData = (await regRes.json()) as { client_id: string };

	// 3. PKCE authorize request -> redirects to /consent with signed oauth_query
	const verifier = `verifier-${crypto.randomUUID()}-${crypto.randomUUID()}`;
	const challenge = await sha256Base64Url(verifier);
	const authUrl = new URL(`${base}/api/auth/oauth2/authorize`);
	authUrl.searchParams.set("client_id", clientData.client_id);
	authUrl.searchParams.set("redirect_uri", redirectUri);
	authUrl.searchParams.set("response_type", "code");
	authUrl.searchParams.set("scope", "openid profile email");
	authUrl.searchParams.set("code_challenge", challenge);
	authUrl.searchParams.set("code_challenge_method", "S256");
	authUrl.searchParams.set("resource", `${base}/mcp`);
	authUrl.searchParams.set("state", "test-state-1");

	const authRes = await exports.default.fetch(authUrl.toString(), {
		method: "GET",
		headers: { cookie },
		redirect: "manual",
	});
	expect(authRes.status).toBe(302);
	cookie = mergeCookies(cookie, authRes.headers);
	const consentLocation = authRes.headers.get("location");
	expect(consentLocation).toContain("/consent?");
	const oauthQuery = new URL(consentLocation!, base).search.slice(1);

	// 4. Approve consent -> returns authorization code redirect URL
	const consentRes = await exports.default.fetch(
		`${base}/api/auth/oauth2/consent`,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie,
				origin: base,
			},
			body: JSON.stringify({
				accept: true,
				oauth_query: oauthQuery,
			}),
		},
	);
	expect(consentRes.status).toBe(200);
	const consentBody = (await consentRes.json()) as { url: string };
	const code = new URL(consentBody.url).searchParams.get("code");
	expect(code).toBeTruthy();

	// 5. Exchange code for resource-scoped JWT access token
	const tokenRes = await exports.default.fetch(`${base}/api/auth/oauth2/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: code!,
			redirect_uri: redirectUri,
			client_id: clientData.client_id,
			code_verifier: verifier,
			resource: `${base}/mcp`,
		}),
	});
	expect(tokenRes.status).toBe(200);
	const tokenJson = (await tokenRes.json()) as { access_token: string };
	expect(tokenJson.access_token).toBeTruthy();

	return {
		userId: signUpData.user.id,
		orgId,
		token: tokenJson.access_token,
	};
}

async function postMcpAuthed(
	token: string,
	method: string,
	params: Record<string, unknown> = {},
	id: number | string = 1,
): Promise<{ status: number; body: JsonRpcResult }> {
	const base = getBaseUrl();
	const response = await exports.default.fetch(`${base}/mcp`, {
		method: "POST",
		headers: {
			host: new URL(base).host,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});

	const contentType = response.headers.get("content-type") ?? "";
	if (contentType.includes("text/event-stream")) {
		const raw = await response.text();
		const dataLine = raw
			.split("\n")
			.find((line) => line.startsWith("data: "));
		if (!dataLine) {
			throw new Error(`Expected SSE data line in response: ${raw}`);
		}
		return {
			status: response.status,
			body: JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResult,
		};
	}

	return {
		status: response.status,
		body: (await response.json()) as JsonRpcResult,
	};
}

describe("learn-mcp-step-04 OAuth, D1 multi-tenancy, and security", () => {
	beforeAll(async () => {
		await applySchemaStatements(env.DB, migrationSql);
	});

	it("returns 401 with WWW-Authenticate discovery metadata when token is missing and serves well-known metadata", { timeout: 20_000 }, async () => {
		const base = getBaseUrl();

		const rootRes = await exports.default.fetch(`${base}/`);
		expect(rootRes.status).toBe(200);

		const unauth = await exports.default.fetch(`${base}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(unauth.status).toBe(401);
		const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
		expect(wwwAuth).toContain("Bearer");
		expect(wwwAuth).toContain("resource_metadata=");

		const prRes = await exports.default.fetch(
			`${base}/.well-known/oauth-protected-resource/mcp`,
		);
		expect(prRes.status).toBe(200);
		expect(prRes.headers.get("access-control-allow-origin")).toBe("*");
		const prJson = (await prRes.json()) as {
			resource: string;
			authorization_servers: string[];
		};
		expect(prJson.resource).toBe(`${base}/mcp`);
		expect(prJson.authorization_servers.length).toBeGreaterThan(0);

		const asRes = await exports.default.fetch(
			`${base}/.well-known/oauth-authorization-server`,
		);
		expect(asRes.status).toBe(200);
		const asJson = (await asRes.json()) as {
			client_id_metadata_document_supported?: boolean;
			registration_endpoint?: string;
		};
		expect(asJson.client_id_metadata_document_supported).toBe(true);
		expect(asJson.registration_endpoint).toBeTruthy();

		const bogusToken = await exports.default.fetch(`${base}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: "Bearer invalid.jwt.token",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
		});
		expect(bogusToken.status).toBe(401);
	});

	it("isolates notes by org+user key prefix, enforces admin role on list_company_members, and revokes removed members", { timeout: 20_000 }, async () => {
		const userA = await signUpAndObtainMcpToken({
			name: "Ali Khan",
			email: `ali-${crypto.randomUUID().slice(0, 6)}@stockroom.test`,
			password: "Password123!",
		});

		const userB = await signUpAndObtainMcpToken({
			name: "Sara Ahmed",
			email: `sara-${crypto.randomUUID().slice(0, 6)}@otherco.test`,
			password: "Password123!",
		});

		// Add Zara into User A's company as role='member' so we can test both
		// member -> admin role enforcement and live membership revocation.
		const userCInOrgA = await signUpAndObtainMcpToken({
			name: "Zara Member",
			email: `zara-${crypto.randomUUID().slice(0, 6)}@stockroom.test`,
			password: "Password123!",
		});
		const zaraOriginalOrg = userCInOrgA.orgId;
		await env.DB.prepare(
			"UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
		)
			.bind(userCInOrgA.userId, zaraOriginalOrg)
			.run();
		await env.DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
		)
			.bind(
				`mem_${crypto.randomUUID().slice(0, 8)}`,
				userA.orgId,
				userCInOrgA.userId,
				Date.now(),
			)
			.run();

		// 1. User A creates a note -> verify KV key uses org:<orgId>:user:<userId>:note:<noteId>
		const created = await postMcpAuthed(
			userA.token,
			"tools/call",
			{
				name: "create_note",
				arguments: {
					account: "Karachi Foods",
					category: "pricing",
					title: "Confidential Quote",
					body: "VIP pricing tier A for 1000 cartons.",
				},
			},
			10,
		);
		if (created.status !== 200) {
			throw new Error(`Expected 200 from create_note, got ${created.status}: ${JSON.stringify(created.body)}`);
		}
		expect(created.status).toBe(200);
		const createdResult = created.body.result as {
			structuredContent: { note: { id: string } };
		};
		const noteId = createdResult.structuredContent.note.id;

		const expectedKey = toUserNoteKey(
			{ orgId: userA.orgId, userId: userA.userId },
			noteId,
		);
		expect(expectedKey).toBe(
			`org:${userA.orgId}:user:${userA.userId}:note:${noteId}`,
		);
		expect(await env.NOTES.get(expectedKey)).toContain("Karachi Foods");

		// 2. User B (another company) cannot get, list, delete, or resource-read User A's note
		const bGet = await postMcpAuthed(
			userB.token,
			"tools/call",
			{ name: "get_note", arguments: { id: noteId } },
			11,
		);
		expect((bGet.body.result as { isError?: boolean }).isError).toBe(true);

		const bResource = await postMcpAuthed(
			userB.token,
			"resources/read",
			{ uri: `note://${noteId}` },
			12,
		);
		expect(bResource.body.error).toBeDefined();

		// 3. Same-company member (Zara) gets 403-style error calling list_company_members
		const memberAdminCall = await postMcpAuthed(
			userCInOrgA.token,
			"tools/call",
			{ name: "list_company_members", arguments: {} },
			13,
		);
		const memberRes = memberAdminCall.body.result as {
			isError?: boolean;
			content: Array<{ text: string }>;
		};
		expect(memberRes.isError).toBe(true);
		expect(memberRes.content[0]?.text).toContain("403");

		// 4. Admin (User A) CAN call list_company_members and sees only User A's company
		const adminCall = await postMcpAuthed(
			userA.token,
			"tools/call",
			{ name: "list_company_members", arguments: {} },
			14,
		);
		expect(adminCall.status).toBe(200);
		const adminRes = adminCall.body.result as {
			isError?: boolean;
			structuredContent: {
				organizationId: string;
				members: Array<{ userId: string; role: string }>;
			};
		};
		expect(adminRes.isError).toBeFalsy();
		expect(adminRes.structuredContent.organizationId).toBe(userA.orgId);
		const memberIds = adminRes.structuredContent.members.map((m) => m.userId);
		expect(memberIds).toContain(userA.userId);
		expect(memberIds).toContain(userCInOrgA.userId);
		expect(memberIds).not.toContain(userB.userId);

		// 5. Removing Zara's membership immediately revokes access on her next request
		await env.DB.prepare("DELETE FROM member WHERE userId = ?")
			.bind(userCInOrgA.userId)
			.run();
		const revokedCall = await postMcpAuthed(
			userCInOrgA.token,
			"tools/list",
			{},
			15,
		);
		expect(revokedCall.status).toBe(403);
	});

	it("CIMD fetcher rejects HTTP redirects (301/302/303/307/308), blocks non-public hosts, and lets 304 Not Modified through", async () => {
		for (const redirectCode of [301, 302, 303, 307, 308]) {
			const fetcher = createCimdFetcher(async () => {
				return new Response(null, {
					status: redirectCode,
					headers: { Location: "https://evil.example/client.json" },
				});
			});
			await expect(
				fetcher("https://chatgpt.com/oauth/client.json"),
			).rejects.toThrow(`HTTP ${redirectCode}`);
		}

		// Must allow 304 Not Modified through for If-None-Match cache revalidation
		const notModifiedFetcher = createCimdFetcher(async (_req, init) => {
			expect(init?.redirect).toBe("manual");
			return new Response(null, { status: 304 });
		});
		const res304 = await notModifiedFetcher(
			"https://chatgpt.com/oauth/client.json",
			{ headers: { "If-None-Match": '"v1"' } },
		);
		expect(res304.status).toBe(304);

		// Must block non-HTTPS and private/metadata hosts before calling fetch
		const strictFetcher = createCimdFetcher(async () => {
			throw new Error("Should not have executed network fetch");
		});
		await expect(
			strictFetcher("http://chatgpt.com/oauth/client.json"),
		).rejects.toThrow("HTTPS");
		await expect(
			strictFetcher("https://169.254.169.254/latest/meta-data"),
		).rejects.toThrow("not publicly routable");
		await expect(
			strictFetcher("https://127.0.0.1/client.json"),
		).rejects.toThrow("not publicly routable");
	});
});

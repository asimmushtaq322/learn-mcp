import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./src/cimd-fetch.ts";

// Empty in-memory SQLite shim with D1's prepare/batch/exec API so `npx auth generate`
// introspects 0 existing tables and emits full CREATE TABLE migrations for D1.
const memDb = new DatabaseSync(":memory:");
const emptyD1Shim = {
	prepare(query: string) {
		const stmt = memDb.prepare(query);
		const wrap = (args: unknown[]) => ({
			all: async () => ({
				results: stmt.all(...(args as never[])),
				success: true,
				meta: { changes: 0, last_row_id: 0 },
			}),
			first: async () => stmt.get(...(args as never[])) ?? null,
			run: async () => {
				const res = stmt.run(...(args as never[]));
				return {
					success: true,
					meta: {
						changes: Number(res.changes ?? 0),
						last_row_id: Number(res.lastInsertRowid ?? 0),
					},
				};
			},
			raw: async () => [],
		});
		return {
			...wrap([]),
			bind: (...args: unknown[]) => wrap(args),
		};
	},
	batch: async () => [],
	exec: async (query: string) => {
		memDb.exec(query);
		return { count: 0, duration: 0 };
	},
} as unknown as D1Database;

export const auth = betterAuth({
	database: emptyD1Shim,
	secret: "cli-schema-generation-placeholder-secret-0000",
	baseURL: "https://learn-mcp-step-04.asimmushtaq322.workers.dev",
	emailAndPassword: { enabled: true },
	plugins: [
		organization({
			allowUserToCreateOrganization: true,
			creatorRole: "admin",
		}),
		jwt(),
		mcp({
			loginPage: "/login",
			consentPage: "/consent",
			resource: "https://learn-mcp-step-04.asimmushtaq322.workers.dev/mcp",
			scopes: ["openid", "profile", "email", "offline_access"],
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			clientRegistrationDefaultApplicationType: "infer",
		}),
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
	],
});

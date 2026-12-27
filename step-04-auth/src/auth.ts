import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import type { JWTPayload } from "jose";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

export interface AuthEnv {
	DB: D1Database;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
}

export interface RequestIdentity {
	userId: string;
	orgId: string;
	role: string;
}

export interface CompanyMemberInfo {
	userId: string;
	name: string;
	email: string;
	role: string;
	joinedAt: string;
}

export function normalizeBaseUrl(rawUrl: string): string {
	return rawUrl.trim().replace(/\/+$/, "");
}

async function resolveDefaultMemberOrg(
	db: D1Database,
	userId: string,
	preferredOrgId?: string,
): Promise<{ organizationId: string; role: string } | null> {
	if (preferredOrgId) {
		const row = await db
			.prepare(
				"SELECT organizationId, role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
			)
			.bind(userId, preferredOrgId)
			.first<{ organizationId: string; role: string }>();
		if (row) return row;
	}

	const firstRow = await db
		.prepare(
			"SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
		)
		.bind(userId)
		.first<{ organizationId: string; role: string }>();

	return firstRow ?? null;
}

async function ensurePersonalOrganization(
	db: D1Database,
	user: { id: string; name?: string | null; email: string },
): Promise<string> {
	const existing = await resolveDefaultMemberOrg(db, user.id);
	if (existing) {
		return existing.organizationId;
	}

	const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	const baseLabel = (user.name?.trim() || user.email.split("@")[0] || "Personal")
		.slice(0, 40)
		.trim();
	const orgName = `${baseLabel}'s Company`;
	const slug = `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}-${orgId.slice(-4)}`;
	const now = Date.now();

	await db
		.prepare(
			"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
		)
		.bind(orgId, orgName, slug, now)
		.run();

	await db
		.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(memberId, orgId, user.id, "admin", now)
		.run();

	return orgId;
}

/**
 * Create a request-scoped Better Auth instance backed by Cloudflare D1.
 * Keeps auth data in D1 and issues audience-scoped OAuth tokens for `/mcp`.
 */
export function createAuth(
	authEnv: AuthEnv,
	waitUntil?: (promise: Promise<unknown>) => void,
	cimdFetcher: ClientMetadataResourceFetch = fetchClientMetadataResource,
) {
	const baseURL = normalizeBaseUrl(authEnv.BETTER_AUTH_URL);
	const resource = `${baseURL}/mcp`;

	return betterAuth({
		database: authEnv.DB,
		secret: authEnv.BETTER_AUTH_SECRET,
		baseURL,
		emailAndPassword: {
			enabled: true,
		},
		advanced: {
			ipAddress: {
				ipAddressHeaders: ["cf-connecting-ip"],
			},
			...(waitUntil ? { backgroundTasks: { handler: waitUntil } } : {}),
		},
		databaseHooks: {
			user: {
				create: {
					after: async (user) => {
						// Guarantee every newly registered user starts inside their own personal company as admin.
						await ensurePersonalOrganization(authEnv.DB, user);
					},
				},
			},
			session: {
				create: {
					before: async (session) => {
						const membership = await resolveDefaultMemberOrg(
							authEnv.DB,
							session.userId,
						);
						if (!membership) return { data: session };
						return {
							data: {
								...session,
								activeOrganizationId: membership.organizationId,
							},
						};
					},
				},
			},
		},
		plugins: [
			organization({
				allowUserToCreateOrganization: true,
				creatorRole: "admin",
			}),
			jwt(),
			mcp({
				loginPage: "/login",
				consentPage: "/consent",
				resource,
				scopes: ["openid", "profile", "email", "offline_access"],
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultApplicationType: "infer",
				resourceSeedScope: "process",
				postLogin: {
					page: "/consent",
					shouldRedirect: () => false,
					consentReferenceId: async ({ user, session }) => {
						const activeOrgId =
							typeof session?.activeOrganizationId === "string"
								? session.activeOrganizationId
								: undefined;
						const membership = await resolveDefaultMemberOrg(
							authEnv.DB,
							user.id,
							activeOrgId,
						);
						if (membership) return membership.organizationId;
						return ensurePersonalOrganization(authEnv.DB, user);
					},
				},
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user?.id) return {};
					const membership = await resolveDefaultMemberOrg(
						authEnv.DB,
						user.id,
						referenceId,
					);
					const orgId =
						membership?.organizationId ??
						(await ensurePersonalOrganization(authEnv.DB, user));
					return { orgId };
				},
			}),
			cimd({
				fetchClientMetadataResource: cimdFetcher,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	});
}

/**
 * Resolve verified caller identity from the validated JWT access token and re-check
 * live company membership + role in D1 on EVERY request so demotions or removals
 * take effect immediately. Never reads userId, orgId, or role from tool arguments.
 */
export async function resolveRequestIdentity(
	db: D1Database,
	claims: JWTPayload,
): Promise<RequestIdentity | null> {
	const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
	const tokenOrgId =
		typeof claims.orgId === "string" ? claims.orgId.trim() : "";

	if (!userId || !tokenOrgId) {
		return null;
	}

	const membership = await db
		.prepare(
			"SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
		)
		.bind(userId, tokenOrgId)
		.first<{ role: string }>();

	if (!membership) {
		return null;
	}

	return {
		userId,
		orgId: tokenOrgId,
		role: membership.role,
	};
}

/**
 * Fetch current members for the verified company (admin-only tool backing query).
 */
export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
): Promise<CompanyMemberInfo[]> {
	const result = await db
		.prepare(
			`SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS createdAt
			 FROM member m
			 INNER JOIN user u ON u.id = m.userId
			 WHERE m.organizationId = ?
			 ORDER BY m.createdAt ASC`,
		)
		.bind(orgId)
		.all<{
			userId: string;
			name: string | null;
			email: string;
			role: string;
			createdAt: number | string;
		}>();

	return result.results.map((row) => ({
		userId: row.userId,
		name: row.name ?? row.email,
		email: row.email,
		role: row.role,
		joinedAt:
			typeof row.createdAt === "number"
				? new Date(row.createdAt).toISOString()
				: String(row.createdAt),
	}));
}

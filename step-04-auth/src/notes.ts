import { z } from "zod";

export const NOTE_CATEGORIES = [
	"call",
	"follow-up",
	"pricing",
	"general",
] as const;

export const NoteCategorySchema = z.enum(NOTE_CATEGORIES);

export const NoteRecordSchema = z.object({
	id: z.string(),
	account: z.string(),
	category: NoteCategorySchema,
	title: z.string(),
	body: z.string(),
	createdAt: z.string(),
});

export const NoteSummarySchema = z.object({
	id: z.string(),
	account: z.string(),
	category: NoteCategorySchema,
	title: z.string(),
	preview: z.string(),
	createdAt: z.string(),
});

export type NoteCategory = z.infer<typeof NoteCategorySchema>;
export type NoteRecord = z.infer<typeof NoteRecordSchema>;
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

export interface TenantScope {
	orgId: string;
	userId: string;
}

/**
 * Every note key starts with the verified company and user ID so one company
 * or teammate can never list, read, or delete another person's notes.
 */
export function toUserNotePrefix(scope: TenantScope): string {
	return `org:${scope.orgId}:user:${scope.userId}:note:`;
}

export function toUserNoteKey(scope: TenantScope, id: string): string {
	return `${toUserNotePrefix(scope)}${id}`;
}

function makePreview(body: string): string {
	const singleLine = body.replace(/\s+/g, " ").trim();
	return singleLine.length > 90
		? `${singleLine.slice(0, 87)}...`
		: singleLine;
}

/**
 * Create a new note scoped strictly to the authenticated company and user.
 */
export async function createNote(
	kv: KVNamespace,
	scope: TenantScope,
	input: {
		account: string;
		category: NoteCategory;
		title: string;
		body: string;
	},
): Promise<NoteRecord> {
	const id = crypto.randomUUID().slice(0, 8);
	const createdAt = new Date().toISOString();
	const record: NoteRecord = {
		id,
		account: input.account,
		category: input.category,
		title: input.title,
		body: input.body,
		createdAt,
	};

	const metadata: NoteSummary = {
		id,
		account: input.account,
		category: input.category,
		title: input.title,
		preview: makePreview(input.body),
		createdAt,
	};

	await kv.put(toUserNoteKey(scope, id), JSON.stringify(record), { metadata });
	return record;
}

/**
 * Fetch a single note only inside the authenticated user's own prefix.
 */
export async function getNote(
	kv: KVNamespace,
	scope: TenantScope,
	id: string,
): Promise<NoteRecord | null> {
	const raw = await kv.get(toUserNoteKey(scope, id), "json");
	if (!raw) {
		return null;
	}
	const parsed = NoteRecordSchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

/**
 * Delete a note owned by the authenticated user inside their active company.
 */
export async function deleteNote(
	kv: KVNamespace,
	scope: TenantScope,
	id: string,
): Promise<NoteRecord | null> {
	const existing = await getNote(kv, scope, id);
	if (!existing) {
		return null;
	}
	await kv.delete(toUserNoteKey(scope, id));
	return existing;
}

/**
 * List short note summaries strictly within the caller's `org:<orgId>:user:<userId>:note:` prefix.
 */
export async function listNotes(
	kv: KVNamespace,
	scope: TenantScope,
	options: {
		account?: string;
		category?: NoteCategory;
		limit: number;
		cursor?: string;
	},
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
	const notes: NoteSummary[] = [];
	const prefix = toUserNotePrefix(scope);
	let currentCursor = options.cursor;
	const normalizedAccount = options.account?.toLowerCase();

	while (notes.length < options.limit) {
		const page = await kv.list<NoteSummary>({
			prefix,
			limit:
				normalizedAccount || options.category
					? 100
					: options.limit - notes.length,
			cursor: currentCursor,
		});

		for (const key of page.keys) {
			let summary = key.metadata;
			if (!summary) {
				const fallback = await getNote(kv, scope, key.name.slice(prefix.length));
				if (!fallback) continue;
				summary = {
					id: fallback.id,
					account: fallback.account,
					category: fallback.category,
					title: fallback.title,
					preview: makePreview(fallback.body),
					createdAt: fallback.createdAt,
				};
			}

			if (
				normalizedAccount &&
				!summary.account.toLowerCase().includes(normalizedAccount)
			) {
				continue;
			}
			if (options.category && summary.category !== options.category) {
				continue;
			}

			notes.push(summary);
			if (notes.length >= options.limit) {
				break;
			}
		}

		if (page.list_complete) {
			currentCursor = undefined;
			break;
		}
		currentCursor = page.cursor;
	}

	return {
		notes,
		nextCursor: currentCursor ?? null,
	};
}

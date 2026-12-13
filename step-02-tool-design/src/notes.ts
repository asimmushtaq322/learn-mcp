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

const KEY_PREFIX = "note:";

function toKvKey(id: string): string {
	return `${KEY_PREFIX}${id}`;
}

function makePreview(body: string): string {
	const singleLine = body.replace(/\s+/g, " ").trim();
	return singleLine.length > 90
		? `${singleLine.slice(0, 87)}...`
		: singleLine;
}

/**
 * Create a new note in Workers KV.
 * Storing notes in KV (instead of module memory) guarantees every copy of the
 * Worker on Cloudflare's network reads and writes the same shared data.
 */
export async function createNote(
	kv: KVNamespace,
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

	await kv.put(toKvKey(id), JSON.stringify(record), { metadata });
	return record;
}

/**
 * Fetch a single full note by ID from Workers KV.
 */
export async function getNote(
	kv: KVNamespace,
	id: string,
): Promise<NoteRecord | null> {
	const raw = await kv.get(toKvKey(id), "json");
	if (!raw) {
		return null;
	}
	const parsed = NoteRecordSchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

/**
 * Delete a note by ID after confirming it exists so callers receive a clear
 * error when an ID does not exist.
 */
export async function deleteNote(
	kv: KVNamespace,
	id: string,
): Promise<NoteRecord | null> {
	const existing = await getNote(kv, id);
	if (!existing) {
		return null;
	}
	await kv.delete(toKvKey(id));
	return existing;
}

/**
 * List short note summaries with optional account/category filters and cursor pagination.
 * Keeps results compact so long lists never crowd out the model's context window.
 */
export async function listNotes(
	kv: KVNamespace,
	options: {
		account?: string;
		category?: NoteCategory;
		limit: number;
		cursor?: string;
	},
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
	const notes: NoteSummary[] = [];
	let currentCursor = options.cursor;
	const normalizedAccount = options.account?.toLowerCase();

	while (notes.length < options.limit) {
		const page = await kv.list<NoteSummary>({
			prefix: KEY_PREFIX,
			limit: normalizedAccount || options.category ? 100 : options.limit - notes.length,
			cursor: currentCursor,
		});

		for (const key of page.keys) {
			let summary = key.metadata;
			if (!summary) {
				const fallback = await getNote(kv, key.name.slice(KEY_PREFIX.length));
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

import { classifyHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch a Client ID Metadata Document (or its jwks_uri) safely from a Cloudflare Worker.
 * - Allows only HTTPS URLs on public-routable hosts (blocks loopback, private, and cloud metadata hosts).
 * - Uses `redirect: "manual"` and explicitly rejects HTTP 301/302/303/307/308 redirects so an
 *   attacker cannot bounce a trusted HTTPS client_id URL to an internal or unauthorized target.
 * - Passes 304 Not Modified responses through untouched so CIMD ETag revalidation works cleanly.
 */
export function createCimdFetcher(
	fetchFn: typeof fetch = fetch,
): ClientMetadataResourceFetch {
	return async (input, init) => {
		const webRequest = new Request(input, init);
		const url = new URL(webRequest.url);

		if (url.protocol !== "https:") {
			throw new TypeError("CIMD metadata fetch requires an HTTPS URL.");
		}
		if (url.username || url.password) {
			throw new TypeError("CIMD metadata URL must not contain credentials.");
		}
		if (webRequest.method !== "GET" && webRequest.method !== "HEAD") {
			throw new TypeError("CIMD metadata fetch supports only GET and HEAD.");
		}

		const hostCheck = classifyHost(url.hostname);
		if (hostCheck.kind !== "public") {
			throw new TypeError(
				`CIMD metadata host "${url.hostname}" is not publicly routable (${hostCheck.kind}).`,
			);
		}

		const response = await fetchFn(webRequest, {
			redirect: "manual",
		});

		if (REDIRECT_STATUSES.has(response.status)) {
			try {
				await response.body?.cancel();
			} catch {
				// Ignore body cancellation failures when aborting a rejected redirect.
			}
			throw new Error(
				`CIMD metadata fetch refused redirect response (HTTP ${response.status}).`,
			);
		}

		// Explicitly preserve 304 Not Modified (used by If-None-Match cache revalidation)
		// and all non-redirect responses.
		return response;
	};
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch =
	createCimdFetcher();

import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestIdentity } from "./auth.ts";

// Request-scoped storage so concurrent Worker requests never share caller identity.
const identityStorage = new AsyncLocalStorage<RequestIdentity>();

export function runWithRequestIdentity<T>(
	identity: RequestIdentity,
	fn: () => Promise<T>,
): Promise<T> {
	return identityStorage.run(identity, fn);
}

export function getRequiredIdentity(): RequestIdentity {
	const identity = identityStorage.getStore();
	if (!identity) {
		throw new Error(
			"Missing verified request identity inside MCP handler. Authentication is required.",
		);
	}
	return identity;
}

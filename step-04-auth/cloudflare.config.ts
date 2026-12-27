import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "b0677e92334b4475bc189eea9ace38fb" }),
			DB: bindings.d1({
				id: "9cc8a4bc-a363-4830-a502-7a7a81856070",
				name: "learn-mcp-step-04-auth",
			}),
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-04.asimmushtaq322.workers.dev",
			),
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
});

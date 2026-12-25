import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "1e8f1cd15c1f4eea935c396c9a041d61" }),
		},
	},
});

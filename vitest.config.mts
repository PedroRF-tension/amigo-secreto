import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const stub = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": stub("./src"),
      // `server-only` throws outside a React Server environment; domain code is safe to test directly.
      "server-only": stub("./tests/helpers/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    globalSetup: ["./tests/helpers/global-setup.ts"],
    setupFiles: ["./tests/helpers/setup.ts"],
    // Integration tests share one database per checkout.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});

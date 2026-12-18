import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    coverage: {
      include: ["src/**/*.ts"],
      exclude: ["src/schema.d.ts"],
      thresholds: { lines: 90, branches: 90 },
      reporter: ["text", "json-summary"],
    },
    reporters: ["default", "junit"],
    outputFile: { junit: "reports/junit.xml" },
  },
});

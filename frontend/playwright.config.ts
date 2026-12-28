import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testMatch: "*.spec.ts",
  timeout: 60000,
  use: { baseURL: process.env.WEB_ORIGIN ?? "http://localhost:3000" },
});

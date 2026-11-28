import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vitest/config";

/** Imports *.md as a text default export, like wrangler's Text rule, so worker/content.gen.ts loads in tests. */
function mdAsText(): Plugin {
  return {
    name: "agu-md-as-text",
    load(id) {
      if (id.endsWith(".md")) return `export default ${JSON.stringify(readFileSync(id, "utf8"))};`;
    },
  };
}

export default defineConfig({
  plugins: [mdAsText()],
  test: {
    include: ["tests/**/*.test.ts"],
  },
});

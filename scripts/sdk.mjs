/** Populate .sdk/ with the LearnHarness plugin API types (type-only; needed for `npm run typecheck`).
 *
 * Usage:
 *   npm run sdk -- <path to a LearnHarness checkout with node_modules installed>
 *   npm run sdk -- <path to the extracted authoring skill's types/ folder>
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = path.join(root, ".sdk");
const source = process.argv[2];
if (!source) {
  console.error("Usage: npm run sdk -- <learnharness checkout | authoring-skill types/ folder>");
  process.exit(1);
}
const resolved = path.resolve(source);
const generator = path.join(resolved, "scripts", "build-plugin-types.mjs");
fs.rmSync(target, { recursive: true, force: true });
if (fs.existsSync(generator)) {
  const result = spawnSync(process.execPath, [generator, target], { cwd: resolved, stdio: "inherit" });
  process.exit(result.status ?? 1);
} else if (fs.existsSync(path.join(resolved, "index.d.ts"))) {
  fs.cpSync(resolved, target, { recursive: true });
  console.log("[sdk] copied types into .sdk/");
} else {
  console.error(`${resolved} is neither a LearnHarness checkout nor a types/ folder.`);
  process.exit(1);
}

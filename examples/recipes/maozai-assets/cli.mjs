#!/usr/bin/env node
// Keep existing CLI callers and MCP imports on the same implementation as the installable Skill.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { run } from "./skill/maozai-assets/scripts/cli.mjs";
export * from "./skill/maozai-assets/scripts/cli.mjs";
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run();

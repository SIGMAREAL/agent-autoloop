// Read-only operator entry point. Never register paths, executable drivers or raw SQL as model tools.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { queryProductionData } from "../production-data.mjs";
import { desktopDriver } from "./runtime.mjs";
import { audit } from "./audit.mjs";

const [config, root, from, to, version] = process.argv.slice(2);
const { PETWINS_EVIDENCE_DIR: evidence, PETWINS_SCRATCH_DIR: scratch } = process.env;
if (
  !config ||
  !root ||
  !scratch ||
  !evidence ||
  ![from, to].every((s) => /^\d{4}-\d{2}-\d{2}T\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)$/.test(s))
)
  throw Error("expected trusted config, desktop root and two ISO dates with zones in a managed workspace");
const { bugGovernance } = JSON.parse(readFileSync(config));
const { reader } = bugGovernance.confirmation ?? bugGovernance.diagnostics;
const driver = await desktopDriver(root, version);
const revision = driver.revision,
  versions = version ? [version] : [];
const result = await audit({
  start: Date.parse(from),
  end: Date.parse(to),
  query: (request) => queryProductionData(reader, request),
  driver,
  scratch,
});
writeFileSync(
  join(evidence, "creation.json"),
  JSON.stringify({ revision, source: driver.source, versions, ...result }, null, 2),
  {
    flag: "wx",
    mode: 0o600,
  },
);
writeFileSync(
  join(evidence, "mechanisms.json"),
  JSON.stringify({ revision, source: driver.source, versions, trials: result.trials }),
  {
    flag: "wx",
    mode: 0o600,
  },
);
console.log(
  result.cutoff,
  result.sessions.length,
  Object.fromEntries(Object.entries(result.trials).map(([k, v]) => [k, v.state])),
);

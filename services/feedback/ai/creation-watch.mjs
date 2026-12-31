import { readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { authorize, output } from "../../../platforms/core/policy.mjs";
import { pollCreations } from "./creation-notices.mjs";
import { queryProductionData } from "./production-data.mjs";

process.umask(0o077);
const [configPath, state, pin] = process.argv.slice(2);
let stage = "configuration";
try {
  if (!state || !/^[a-f0-9]{64}$/.test(pin || "") || statSync(configPath).mode & 0o077) throw Error();
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  authorize(config, "raw");
  authorize(config, "statistics");
  if (config.rawProductionData !== true || !config.newUserDrag) throw Error();
  const port = await output(config);
  const send = port.privateNotices(config, pin);
  stage = "checkpoint";
  const db = new DatabaseSync(state);
  try {
    if (statSync(state).mode & 0o077) throw Error();
    const result = await pollCreations({
      db,
      pin,
      read: async (sql) => {
        stage = "query";
        return queryProductionData(config.newUserDrag, { sql, limit: 1 });
      },
      send: async (message) => {
        stage = "delivery";
        return send(message);
      },
    });
    if (result.activated || result.sent || result.updated || result.held) console.log(JSON.stringify(result));
  } finally {
    db.close();
  }
} catch {
  console.error(JSON.stringify({ at: new Date().toISOString(), failed: stage }));
  process.exitCode = 1;
}

// A blue-green promotion may leave an obsolete name and a still-running previous API.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("the reader uses the current release port and refuses an ambiguous or missing active peer", () => {
  const reader = readFileSync(new URL("../production-data-reader.py", import.meta.url), "utf8");
  assert.match(reader, /active_container\(config\)/);
  execFileSync("python3", [
    "-B",
    "-c",
    reader.split("request = OPS_REQUEST")[0] +
      `
from unittest.mock import patch
c = {'production': {'api': {'container':'legacy'}}}
assert active_container(c) == 'legacy'
c['activeAPIState'] = '/stub/state.json'
with patch.object(Path, 'read_text', return_value='{"candidatePort":18157,"status":"deploy-only-noop"}'), patch.object(subprocess,'check_output') as run:
    run.return_value='current'
    assert active_container(c)=='current'
    assert 'publish=18157' in run.call_args.args[0]
    for run.return_value in ['', 'previous\\ncurrent']:
        try:
            active_container(c)
        except ValueError:
            continue
        raise AssertionError('expected one active API')
`,
  ]);
});

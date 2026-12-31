// Filtering or sorting the gallery must never change a share's download indices.
import assert from "node:assert/strict";
import { test } from "node:test";
import { browse, describe } from "../packages/templates/assets/catalog.mjs";

test("folder, filename terms and type intersect without renumbering original links", () => {
  const files = ["README.md", "视频/长/猫 D1.MP4", "视频/猫-2.mov", "视频/D1.png", "猫/D1.mp4"].map((path, i) =>
    describe(path, 10 - i, "/s/grant/" + i),
  );
  assert.deepEqual(
    browse(files, "视频", "d1 猫", "video", "name").map((f) => f.url),
    ["/s/grant/1"],
  );
  assert.deepEqual(
    browse(files, "", "", "video", "size").map((f) => f.url),
    ["/s/grant/1", "/s/grant/2", "/s/grant/4"],
  );
  assert.equal(files[0].name, "README.md");
  assert.equal(files[0].kind, "file");
  assert.equal(browse(files, "视频", "", "all", "gallery").length, 3);
});
test("the overview shows different visual folders before generic files", () => {
  const files = ["A/info.md", "A/logo.png", "A/logo2.png", "B/b.png", "C/c.mp4"].map((path, i) =>
    describe(path, 10 - i, "/" + i),
  );
  const view = browse(files, "", "", "all", "gallery");
  assert.deepEqual(
    view.map((f) => f.url),
    ["/1", "/3", "/4", "/2", "/0"],
  );
  assert.equal(files[0].url, "/0");
});

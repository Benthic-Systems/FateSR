// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";

const site = new URL("../../../website/", import.meta.url);
const source = new URL("../src/", import.meta.url);
const viewer = new URL("viewer/", site);
const files = ["index.html", "style.css", "app.js", "formats.js", "renderer.js", "skeleton.js",
  "demo.js", "obj.js", "catalog.js", "fdata.js", "fdata-worker.js", "folder-store.js", "library-query.js",
  "FData-GPL-3.0.txt", "third-party-notices.txt"];

test("landing page links to the viewer and the viewer links home", async () => {
  const home = await readFile(new URL("index.html", site), "utf8");
  const html = await readFile(new URL("index.html", viewer), "utf8");
  assert.match(home, /<nav class="nav"[^>]*>[\s\S]*?<a href="\.\/viewer\/">Asset viewer<\/a>/);
  assert.match(html, /<a class="brand" href="\.\.\/" aria-label="Asset Viewer, EIGETSU home">/);
  assert.match(html, /<a id="archive-link" class="tool-link" href="\.\.\/archive\/" hidden>Image archive<\/a>/);
  await readFile(new URL("archive/index.html", site));
  for (const [, href] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    if (href.startsWith("#") || href === "../" || href === "../archive/") continue;
    if (href.startsWith("../fonts/")) {
      await readFile(new URL(href.slice(3), site));
      continue;
    }
    assert.ok(href.startsWith("./"), "Unexpected viewer URL: " + href);
    assert.ok([...files, "LICENSE.txt", "eigetsu-source.zip"].includes(href.slice(2)),
      "Missing viewer resource: " + href);
  }
});

test("published files match the viewer source and include matching GPL source", async () => {
  assert.deepEqual((await readdir(viewer)).sort(), [...files, "LICENSE.txt", "eigetsu-source.zip"].sort());
  for (const name of files) {
    assert.deepEqual(await readFile(new URL(name, viewer)), await readFile(new URL(name, source)), name);
  }
  const zip = await readFile(new URL("eigetsu-source.zip", viewer));
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 8), 0, "Expected stored ZIP entry");
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    assert.ok(!entries.has(name), "Duplicate ZIP entry: " + name);
    entries.set(name, zip.subarray(start, start + size));
    offset = start + size;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  const fonts = ["CormorantGaramond-Regular.ttf", "CormorantGaramond-Bold.ttf",
    "Inter-Regular.ttf", "Inter-Bold.ttf", "OFL-Cormorant-Garamond.txt", "OFL-Inter.txt"];
  const rootFiles = ["LICENSE", "README.md", "package.json", "build.mjs", "preview.mjs", "source-archive.mjs"];
  const toolFiles = ["tools/build-catalog.mjs"];
  const tests = await readdir(new URL("../tests/", import.meta.url));
  const expected = [...rootFiles, ...toolFiles, ...files.map(n => "src/" + n), ...tests.map(n => "tests/" + n),
    ...fonts.map(n => "fonts/" + n)];
  assert.deepEqual([...entries.keys()].sort(), expected.sort(), "Source ZIP file set");
  for (const name of expected) {
    const url = name.startsWith("fonts/") ? new URL(name, site) : new URL("../" + name, import.meta.url);
    assert.deepEqual(entries.get(name), await readFile(url), "Source ZIP: " + name);
  }
  const css = await readFile(new URL("style.css", viewer), "utf8");
  for (const name of fonts.filter(n => n.endsWith(".ttf"))) {
    assert.ok(css.includes('url("../fonts/' + name + '")'), name);
  }
  assert.deepEqual(await readFile(new URL("LICENSE.txt", viewer)), await readFile(new URL("../LICENSE", import.meta.url)));
});

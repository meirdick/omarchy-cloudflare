const { test } = require("node:test")
const assert = require("node:assert")
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const Api = require("../Api.js")
const URL = "https://x/list?per_page=50"

test("next page from each kind of result_info", () => {
  assert.equal(Api.nextPageUrl(URL, null), "")
  assert.equal(Api.nextPageUrl(URL, { page: 1, total_pages: 2 }), URL + "&page=2")
  assert.equal(Api.nextPageUrl(URL + "&page=2", { page: 2, total_pages: 3 }), URL + "&page=3")
  assert.equal(Api.nextPageUrl(URL, { page: 3, total_pages: 3 }), "")
  assert.equal(Api.nextPageUrl(URL, { page: 1, per_page: 100, total_count: 101 }), URL + "&page=2")
  assert.equal(Api.nextPageUrl("https://x/pages", { page: 1, total_pages: 2 }), "https://x/pages?page=2")
  assert.equal(Api.nextPageUrl(URL + "&cursor=a", { cursor: "b=" }), URL + "&cursor=b%3D")
})

test("pages merge for plain lists and for R2", () => {
  assert.deepEqual(Api.mergePages(Api.mergePages(null, [1]), [2]), [1, 2])
  assert.deepEqual(Api.mergePages({ buckets: [1] }, { buckets: [2] }), { buckets: [1, 2] })
})

test("the project name is not taken from a binding or a comment", () => {
  assert.equal(Api.projectName("wrangler.toml", '[[d1_databases]]\nname = "db"'), "")
  assert.equal(Api.projectName("wrangler.toml", 'name = "app"\n[vars]\nname = "x"'), "app")
  assert.equal(Api.projectName("wrangler.jsonc",
    '{ // "name": "no"\n "durable_objects": { "bindings": [{ "name": "DO" }] },\n "name": "app" }'), "app")
})

test("the scan script output parses", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-scan-"))
  fs.mkdirSync(path.join(root, "a"))
  fs.writeFileSync(path.join(root, "a", "wrangler.toml"), 'name = "app"')
  const out = execFileSync("bash", ["-c", Api.projectScanScript, root]).toString()
  assert.deepEqual(Api.parseProjectScan(out), { app: path.join(root, "a") })
  fs.rmSync(root, { recursive: true })
})

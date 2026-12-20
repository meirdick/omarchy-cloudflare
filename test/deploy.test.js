const { test } = require("node:test")
const assert = require("node:assert")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const SCRIPT = path.join(__dirname, "..", "deploy.sh")

// A project folder and a stand-in wrangler that prints what it was asked.
function setup(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-deploy-"))
  const dir = path.join(root, "app")
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, "wrangler.toml"), config || 'name = "app"\n')
  fs.writeFileSync(path.join(root, "wrangler"),
    '#!/bin/sh\necho "$CLOUDFLARE_ACCOUNT_ID $*"\n', { mode: 0o755 })
  const env = { PATH: root + ":" + process.env.PATH, CLOUDFLARE_ACCOUNT_ID: "other" }
  const sh = (...args) => spawnSync("bash", [SCRIPT, ...args], { env })
  const state = () => sh("state", dir).stdout.toString().split("\n")[0]
  return { root, dir, sh, state }
}

test("runs against the confirmed account and name", () => {
  const p = setup()
  const out = p.sh("run", p.dir, "acct1", p.state(), "pages", "app")
  assert.equal(out.stdout.toString(), "acct1 pages deploy --project-name app\n")
})

test("refuses a checkout that changed", () => {
  const p = setup()
  const state = p.state()
  fs.appendFileSync(path.join(p.dir, "wrangler.toml"), "# edit\n")
  assert.equal(p.sh("run", p.dir, "acct1", state, "deploy", "app").status, 1)
})

test("refuses a config pinned to another account", () => {
  const p = setup('name = "app"\naccount_id = "acct2"\n')
  assert.equal(p.sh("run", p.dir, "acct1", p.state(), "deploy", "app").status, 1)
})

test("refuses a Pages cache for another account in a parent folder", () => {
  const p = setup()
  const cache = path.join(p.root, "node_modules", ".cache", "wrangler")
  fs.mkdirSync(cache, { recursive: true })
  fs.writeFileSync(path.join(cache, "pages.json"), '{"account_id":"acct2"}')
  assert.equal(p.sh("run", p.dir, "acct1", p.state(), "pages", "app").status, 1)
})

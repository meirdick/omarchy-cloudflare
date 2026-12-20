const { test } = require("node:test")
const assert = require("node:assert")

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

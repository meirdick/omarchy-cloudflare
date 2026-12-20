// Pure request-building and response-parsing helpers. No QML state lives here;
// Service.qml owns everything mutable and calls into this file for strings.

var API = "https://api.cloudflare.com/client/v4"
var DASH = "https://dash.cloudflare.com"

// ---------------------------------------------------------------- wrangler

// Pull the OAuth token out of wrangler's config. Wrangler writes plain
// `key = "value"` lines, so a line-oriented match is enough and avoids
// shipping a TOML parser for three fields.
function parseWranglerConfig(text) {
  var out = { token: "", expiresMs: 0, scopes: [] }
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    var token = line.match(/^\s*oauth_token\s*=\s*"([^"]*)"/)
    if (token) { out.token = token[1]; continue }
    var expires = line.match(/^\s*expiration_time\s*=\s*"([^"]*)"/)
    if (expires) {
      var parsed = Date.parse(expires[1])
      out.expiresMs = isFinite(parsed) ? parsed : 0
      continue
    }
    var scopes = line.match(/^\s*scopes\s*=\s*\[(.*)\]/)
    if (scopes) {
      var found = scopes[1].match(/"([^"]+)"/g)
      out.scopes = found ? found.map(function(s) { return s.slice(1, -1) }) : []
    }
  }
  return out
}

// ---------------------------------------------------------------- transport

// curl config text for `curl -K -`. Only the token travels this way: argv is
// world-readable through /proc/<pid>/cmdline, so anything secret must not go
// there. Request bodies are not secret and ride in argv, which avoids having
// to escape JSON into curl's config quoting rules.
function curlConfig(token, url) {
  // Boolean options are bare words here — curl's config parser rejects
  // `location = false` as trailing garbage. Not following redirects is the
  // default, so the option is simply absent.
  return [
    'silent',
    'show-error',
    'max-time = 25',
    'header = "Authorization: Bearer ' + token + '"',
    'header = "Accept: application/json"',
    'url = "' + url + '"'
  ].join("\n") + "\n"
}

// argv for a GET. The config arrives on stdin; see curlConfig.
function curlGet() {
  return ["curl", "-K", "-"]
}

// argv for a JSON POST.
function curlPost(body) {
  return ["curl", "-K", "-", "-X", "POST", "-H", "Content-Type: application/json", "--data-binary", body]
}

// Cloudflare wraps every REST response in {success, errors, result}. Returns a
// uniform shape so callers never branch on transport vs application failure.
function parseEnvelope(text) {
  var raw = String(text || "").trim()
  if (raw === "") return { ok: false, result: null, error: "empty response" }
  var parsed
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    return { ok: false, result: null, error: "unparseable response" }
  }
  if (parsed && parsed.success === true)
    return { ok: true, result: parsed.result, info: parsed.result_info || null, error: "" }
  var message = ""
  if (parsed && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    message = String(parsed.errors[0].message || "")
    if (parsed.errors[0].code) message += " (" + parsed.errors[0].code + ")"
  }
  return { ok: false, result: null, error: message || "request failed", code: parsed && Array.isArray(parsed.errors) && parsed.errors.length ? parsed.errors[0].code : 0 }
}

// ---------------------------------------------------------------- pages

// The URL of the page after `url`, or "" when this was the last one.
// Cloudflare reports this in three ways: a cursor (R2), a page total, or only
// an item total and a page size (D1).
function nextPageUrl(url, info) {
  if (!info) return ""
  var base = String(url).replace(/([?&])(page|cursor)=[^&]*&?/g, "$1").replace(/[?&]$/, "")
  var join = base.indexOf("?") >= 0 ? "&" : "?"
  if (info.cursor && info.is_truncated !== false && info.is_truncated !== "false")
    return base + join + "cursor=" + encodeURIComponent(info.cursor)
  var page = Number(info.page) || 0
  var total = Number(info.total_pages) || 0
  if (!total && Number(info.per_page) > 0) total = Math.ceil((Number(info.total_count) || 0) / Number(info.per_page))
  return page > 0 && page < total ? base + join + "page=" + (page + 1) : ""
}

// Two pages of one list. R2 wraps its array in {buckets: []}.
function mergePages(sofar, next) {
  if (sofar === null) return next
  if (Array.isArray(sofar)) return sofar.concat(Array.isArray(next) ? next : [])
  if (sofar && Array.isArray(sofar.buckets))
    return { buckets: sofar.buckets.concat(next && Array.isArray(next.buckets) ? next.buckets : []) }
  return sofar
}

// GraphQL answers 200 with a top-level `errors` array instead of the REST
// envelope, so it needs its own unwrap.
function parseGraphql(text) {
  var raw = String(text || "").trim()
  if (raw === "") return { ok: false, data: null, error: "empty response" }
  var parsed
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    return { ok: false, data: null, error: "unparseable response" }
  }
  if (parsed && Array.isArray(parsed.errors) && parsed.errors.length > 0)
    return { ok: false, data: null, error: String(parsed.errors[0].message || "graphql error") }
  if (!parsed || !parsed.data) return { ok: false, data: null, error: "no data" }
  return { ok: true, data: parsed.data, error: "" }
}

// ---------------------------------------------------------------- endpoints

function accountsUrl() { return API + "/accounts?per_page=50" }
// Filtered by account. Unfiltered, this returns every zone the token can see,
// so a second account showed the first account's domains.
function zonesUrl(acc) { return API + "/zones?per_page=50&account.id=" + encodeURIComponent(acc) }
function workersUrl(acc) { return API + "/accounts/" + acc + "/workers/scripts" }
// The Pages list endpoint rejects `per_page` outright ("Invalid list options
// provided"), unlike every other list endpoint here. It must stay bare.
function pagesUrl(acc) { return API + "/accounts/" + acc + "/pages/projects" }
function r2Url(acc) { return API + "/accounts/" + acc + "/r2/buckets?per_page=100" }
function d1Url(acc) { return API + "/accounts/" + acc + "/d1/database?per_page=100" }
function kvUrl(acc) { return API + "/accounts/" + acc + "/storage/kv/namespaces?per_page=100" }
function queuesUrl(acc) { return API + "/accounts/" + acc + "/queues" }

// Live URLs. Custom domains come back for the whole account in one call, which
// is the cheap half of the problem.
function workersDomainsUrl(acc) { return API + "/accounts/" + acc + "/workers/domains" }
function workersSubdomainUrl(acc) { return API + "/accounts/" + acc + "/workers/subdomain" }
// The expensive half: whether <name>.<subdomain>.workers.dev is actually served
// is per script, with no bulk endpoint. A script with it disabled would
// otherwise be given a link that 404s, so this has to be asked for each one.
function scriptSubdomainUrl(acc, name) {
  return API + "/accounts/" + acc + "/workers/scripts/" + encodeURIComponent(name) + "/subdomain"
}
function graphqlUrl() { return API + "/graphql" }
function purgeUrl(zoneId) { return API + "/zones/" + zoneId + "/purge_cache" }

// ---------------------------------------------------------------- graphql

function hourStamp(ms) { return new Date(Math.floor(ms / 3600000) * 3600000).toISOString().slice(0, 19) + "Z" }

// One query for everything the panel shows. Windows end at the last full hour,
// so the current 24 hours and the 24 hours before them have the same length.
//
// `hourly` feeds the sparklines and the change against the previous 24 hours.
// CPU time P90 cannot be added up from hourly values, so it is asked for twice
// as a whole-window figure (`cpuNow`, `cpuPrev`).
//
// `zoneTag` is selected with each zone's groups: the zones come back in no
// fixed order, and matching by position would give one domain another's traffic.
function usageQuery(accountId, zoneIds, nowMs) {
  var end = hourStamp(nowMs)
  var mid = hourStamp(nowMs - 24 * 3600000)
  var start = hourStamp(nowMs - 48 * 3600000)
  var cur = '{datetime_geq:"' + mid + '",datetime_lt:"' + end + '"}'
  var both = '{datetime_geq:"' + start + '",datetime_lt:"' + end + '"}'
  var prev = '{datetime_geq:"' + start + '",datetime_lt:"' + mid + '"}'

  var q = 'query{viewer{'
  q += 'accounts(filter:{accountTag:"' + accountId + '"}){'
  q += 'scripts:workersInvocationsAdaptive(limit:500,filter:' + cur + ')'
  q += '{sum{requests errors}dimensions{scriptName}}'
  q += 'hourly:workersInvocationsAdaptive(limit:100,filter:' + both + ',orderBy:[datetimeHour_ASC])'
  q += '{sum{requests errors}quantiles{cpuTimeP90}dimensions{datetimeHour}}'
  q += 'cpuNow:workersInvocationsAdaptive(limit:1,filter:' + cur + '){quantiles{cpuTimeP90}}'
  q += 'cpuPrev:workersInvocationsAdaptive(limit:1,filter:' + prev + '){quantiles{cpuTimeP90}}'
  q += 'r2StorageAdaptiveGroups(limit:200,filter:' + cur + ')'
  q += '{max{payloadSize objectCount}dimensions{bucketName}}'
  q += 'd1AnalyticsAdaptiveGroups(limit:200,filter:' + cur + ')'
  q += '{sum{rowsRead rowsWritten}dimensions{databaseId}}'
  q += '}'
  if (zoneIds && zoneIds.length > 0) {
    var tags = zoneIds.map(function(id) { return '"' + id + '"' }).join(",")
    q += 'zones(filter:{zoneTag_in:[' + tags + ']}){zoneTag '
    q += 'httpRequests1hGroups(limit:100,filter:' + both + ',orderBy:[datetime_ASC])'
    q += '{dimensions{datetime}sum{requests cachedRequests bytes threats}}'
    q += '}'
  }
  q += '}}'
  return JSON.stringify({ query: q })
}

// ---------------------------------------------------------------- dashboard

// The `?to=/:account/...` form makes the dashboard resolve the account itself,
// so these stay correct even for an account the plugin has not fetched yet.
function dashAccount(path) { return DASH + "/?to=/:account" + path }

function dashUrlFor(row) {
  if (!row) return DASH
  switch (row.kind) {
  case "worker":  return dashAccount("/workers/services/view/" + encodeURIComponent(row.name) + "/production")
  case "pages":   return dashAccount("/pages/view/" + encodeURIComponent(row.name))
  case "r2":      return dashAccount("/r2/default/buckets/" + encodeURIComponent(row.name))
  case "d1":      return dashAccount("/workers/d1/databases/" + encodeURIComponent(row.id))
  case "kv":      return dashAccount("/workers/kv/namespaces/" + encodeURIComponent(row.id))
  case "queue":   return dashAccount("/workers/queues/view/" + encodeURIComponent(row.id))
  case "zone":    return DASH + "/?to=/" + encodeURIComponent(row.name)
  case "token":   return row.url
  case "deploy":  return row.target === "pages"
    ? dashAccount("/pages/view/" + encodeURIComponent(row.name))
    : dashAccount("/workers/services/view/" + encodeURIComponent(row.name) + "/production")
  }
  return DASH
}

// Shortcuts to the pages that mint credentials. Every one of these is buried
// several clicks deep in the dashboard, which is the whole reason they are here.
//
// `kind` and `name` are what the row renderer reads. Leaving them off is why
// these first rendered with the fallback glyph and no subtitle.
function tokenShortcuts() {
  return [
    { kind: "token", id: "account-tokens", name: "Account API tokens", hint: "Workers, R2, D1 — account scoped", url: dashAccount("/api-tokens") },
    { kind: "token", id: "user-tokens",    name: "User API tokens",    hint: "Your personal token, inherits your roles", url: DASH + "/profile/api-tokens" },
    { kind: "token", id: "r2-tokens",      name: "R2 / S3 credentials", hint: "Access Key ID + Secret for S3 clients", url: dashAccount("/r2/api-tokens") },
    { kind: "token", id: "ai-gateway",     name: "AI Gateway",          hint: "Gateway settings and auth tokens", url: dashAccount("/ai/ai-gateway") },
    { kind: "token", id: "turnstile",      name: "Turnstile widgets",   hint: "Site key and secret key", url: dashAccount("/turnstile") }
  ]
}

// ---------------------------------------------------------------- scanning

// Emits each wrangler config under $0 as `RS path LF contents`. Run through
// `bash -c script "$root"` with the root as a positional argument — never
// interpolated into the script text.
var projectScanScript =
  'root="$0"\n' +
  '[ -d "$root" ] || exit 0\n' +
  'find "$root" -maxdepth 3 -type f \\( -name wrangler.toml -o -name wrangler.jsonc -o -name wrangler.json \\) \\\n' +
  '  -not -path "*/node_modules/*" -not -path "*/.git/*" 2>/dev/null | while IFS= read -r f; do\n' +
  '  printf "\\036%s\\n" "$f"\n' +
  '  head -c 65536 "$f"\n' +
  '  printf "\\n"\n' +
  'done\n'

// The project's own name. Bindings and environments have `name` keys too, so
// TOML stops at the first table and JSON only reads the outermost object.
function projectName(file, text) {
  var source = String(text || "")
  var m
  if (/\.toml$/.test(file)) {
    var lines = source.split("\n")
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) break
      m = lines[i].match(/^\s*name\s*=\s*["']([^"']*)["']/)
      if (m) return m[1]
    }
    return ""
  }
  // Strings, comments, brackets and colons are all that matter here.
  var tokens = source.match(/"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}\[\]:]/g) || []
  var depth = 0
  for (var t = 0; t < tokens.length; t++) {
    var token = tokens[t]
    if (token === "{" || token === "[") depth++
    else if (token === "}" || token === "]") depth--
    else if (depth === 1 && token === '"name"' && tokens[t + 1] === ":") {
      var value = tokens[t + 2]
      return value && value.charAt(0) === '"' ? value.slice(1, -1) : ""
    }
  }
  return ""
}

function parseProjectScan(text) {
  var map = {}
  var blocks = String(text || "").split("\x1e")
  for (var i = 0; i < blocks.length; i++) {
    var end = blocks[i].indexOf("\n")
    if (end < 0) continue
    var file = blocks[i].slice(0, end)
    var name = projectName(file, blocks[i].slice(end + 1))
    if (name) map[name] = file.slice(0, file.lastIndexOf("/"))
  }
  return map
}

if (typeof module !== "undefined") {
  module.exports = {
    parseEnvelope: parseEnvelope, nextPageUrl: nextPageUrl, mergePages: mergePages,
    projectScanScript: projectScanScript, projectName: projectName,
    parseProjectScan: parseProjectScan
  }
}

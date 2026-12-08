# UI contract with the agent

The UI (ui/server.mjs + ui/index.html) runs `node_modules/.bin/tsx agent/cli.ts input/ui-run.json`
and expects exactly this from agent/cli.ts.

## 1. Console output

Phase header lines, exactly:

    === PROBING ===
    === PLANNING ===
    === GENERATING ===
    === RUNNING TESTS ===
    === SUMMARY ===

Inside PROBING, PLANNING and GENERATING, one line per endpoint that starts with the endpoint id,
then OK or FAILED, then detail:

    create-product OK 201
    create-product OK 5 cases
    create-product OK written generated/create-product.spec.ts
    update-product FAILED static gate: contains process.env

In read-only mode (section 7) an endpoint that is not run prints, in each of the three phases:

    create-product SKIPPED read-only mode

Right after "=== PROBING ===" the agent prints the safety line, and for a production host with
writes allowed a warning line:

    safety: local host, full mode
    WARNING: write requests enabled against a production host

At the end of the probe phase, after the per-endpoint lines, two more lines report what the redaction
layer replaced and what the probe's own setup data cleanup did (section 9). The UI ignores both:

    redaction: standard, 3 value(s) replaced
    cleanup: created 3, deleted 3, failed 0, no delete endpoint 0

A refused run prints one line, no phase headers, and exits 2 (section 13):

    REFUSED: api.example.com looks like a production host. Set allowProduction to run read-only tests.

Exit codes are 0, 1 or 2 (section 13): a completed run with failed tests exits 1 unless `--fail-on none` is set; a refused host, no tests, a budget stop or any other tool or setup error exits 2.

## 2. out/summary.json

    {
      "status": "completed" | "stopped-budget" | "no-tests" | "refused",
      "inputFile": "input/local-shop.json",
      "baseUrl": "http://localhost:4000",
      "safety": { "hostClass": "local", "mode": "full", "allowProduction": false, "allowWrites": false },
      "requestsSent": 61,
      "startedAt": "2026-10-17T10:00:00.000Z",
      "durationSec": 74,
      "claudeCalls": { "used": 10, "budget": 30 },
      "totals": { "endpoints": 5, "testsGenerated": 23, "passed": 21, "failed": 2 },
      "endpoints": [
        {
          "id": "create-product", "method": "POST", "path": "/products", "requiresAuth": true,
          "probeStatus": 201, "casesPlanned": 5, "specWritten": true,
          "specFile": "create-product.spec.ts", "passed": 4, "failed": 1, "failureReason": null,
          "skippedReason": null
        }
      ],
      "findings": [
        {
          "endpointId": "create-product",
          "testTitle": "[invalid-input] create-product rejects price sent as text",
          "type": "invalid-input", "expectedStatus": "4xx", "actualStatus": 500,
          "classification": "suspected API finding",
          "error": "first 300 characters of the Playwright error"
        }
      ]
    }

Since Phase 2 the summary also has a top-level "testFramework": "playwright" | "pactum", the adapter that
generated and ran the tests (the input file's optional "framework" field, default playwright). On a
pactum run there is no reports/html folder (htmlReport is null) and allureReport is "reports/allure-report"
when the Allure report was built from the Mocha results and the status file (null with the reason in the
console otherwise); the console says "framework: pactum" right after the safety line. Everything else in the summary has the same shape for both frameworks.

Optional top-level "layout": "clients" when the input asked for the client layer (`"layout": "clients"`,
Playwright only): the tests send their requests through client classes the agent wrote. The field is
absent for the default flat layout, and nothing else in the summary changes. The console prints
"layout: clients (N client class(es): ...)" after the framework line. The UI does not read either yet.

Since Phase 4 the summary also has a top-level "selection": null | { "<dimension>": "<value>", ... }. It is
null for an input file with a plain baseUrl (every UI run). For an input file with a profile block
(environments, brands, regions) it is the selection the run used, and baseUrl is the resolved base URL
for that selection; the console then prints "selection: env=staging, brand=alpha -> https://..." right
after the framework line. The UI does not read it.

Since Phase 5 a finding's "type" can also be "authz" (a request by another auth role that should have
been rejected). Rule 4 for it is the same as for auth and invalid-input: a 2xx actual status is a
"suspected API finding", a 403 or 404 is a pass, anything else "needs review". The expectedStatus string
for it is "403|404". Inputs with auth types other than the fixed header (query, cookie, login) and with
auth.roles are CLI only for now: the UI's input check still accepts only auth { header, valueEnv }.

Since Phase 8 the summary also has a top-level "model": { "provider": "anthropic" | "openai", "model": "<id>",
"via": "api" | "cli" }: which model provider wrote the plans and specs and whether it was reached through an
API key or the Claude Code login. The console prints "model: <provider> <model> (API key|Claude Code login)"
right after the framework line. The "[claude]" per-call lines keep their label for every provider.
The UI shows the current choice from GET /api/settings (section 10); it does not read this field.

probeStatus is null when the probe failed. specFile is null when no spec was written.
classification is "suspected API finding" or "needs review".
skippedReason is null, or "skipped: read-only mode" for an endpoint the safety guard did not run (section 7).
safety and requestsSent are described in section 7.

## 3. Files the UI reads

- generated/<endpointId>.spec.ts (code viewer)
- reports/html/ (Playwright HTML report, served at /report/)

## 4. Additions for the framework export and custom APIs

Input file changes:
- optional top-level "name" (lowercase letters, numbers, dashes). Used as the framework folder name.
- "auth" is optional. Without it, ctx.api and ctx.noAuthApi behave the same, and no endpoint may have requiresAuth true.
- When auth.valueEnv is "CUSTOM_API_AUTH", the UI passes the value to the agent process in the
  CUSTOM_API_AUTH environment variable for that run only. It is never written to disk. This is the
  only auth value the page ever takes; every other auth type and every role reads `.env` (section 11).

out/summary.json gets one more top-level field:

    "framework": {
      "name": "local-shop",
      "dir": "frameworks/local-shop",
      "zip": "out/framework.zip",
      "files": ["package.json", "playwright.config.ts", "tests/fixtures/ctx.ts", "tests/create-product.spec.ts", "..."],
      "specCount": 5
    }

framework is null when no spec was written. files are paths relative to dir.

New UI routes:
- POST /api/run body may include "authValue" (string)
- POST /api/inputs/save { name, json } writes input/<name>.json (kit files protected, auth values refused)
- GET /api/framework/download streams out/framework.zip

## 5. Allure report

out/summary.json gets "allureReport": "reports/allure-report" when the Allure HTML report was generated
for this run, or null when it was not. The UI shows an "Open Allure report" button only when it is set,
and serves the folder at /allure/. Both frameworks produce it: Playwright through allure-playwright,
Pactum from the Mocha JSON results and reports/pactum/status.json (one Allure result per test, the
redacted evidence files attached).

## 6. Importers

New UI route:

    POST /api/import  { "type": "postman" | "openapi" | "curl" | "har" | "text", "content": "<source text>" }

The server runs `node_modules/.bin/tsx agent/import.ts <type>` with `content` on stdin (no environment
variable with AUTH in its name). It writes nothing to disk and never logs the content; it logs only
the type, the counts, and the `[claude]` call lines of a text import.

Responses:

- 200: exactly the JSON that agent/import.ts prints:

      {
        "input": { "name": "...", "baseUrl": "http://localhost:4000", "defaultHeaders": { ... },
                   "auth": { "header": "Authorization", "valueEnv": "CUSTOM_API_AUTH" },
                   "endpoints": [ { "id": "get-products-id", "method": "GET", "path": "/products/{id}",
                                    "requiresAuth": false, "setup": { "endpointId": "post-products", "idField": "id" } } ] },
        "skipped": [ { "item": "Track event (POST https://analytics.example.com/track)", "reason": "origin ... differs from the base URL ..." } ],
        "warnings": [ "Auth value removed. Enter it in the auth field before running." ]
      }

  `input` has the input file shape (section 4), except that `baseUrl` may be "" when the source has
  none; the user must fill it in before running. `name` and `auth` are optional. `auth.valueEnv` is
  always "CUSTOM_API_AUTH". No credential value ever appears in the response.
  For `text`, `content` may be a single Confluence page link instead of text: the importer reads the
  page with the `ATLASSIAN_*` settings (section on test cases from links) and its first warning is
  `Read from Confluence page "<title>".` A link it cannot read is a 422 whose `error` starts with
  `Could not read the Confluence page: `.
- 400 `{ "error" }`: unknown type, or content missing or not a string
- 413 `{ "error" }`: content over 5 MB
- 422 `{ "error" }`: the importer failed (nothing importable, not valid JSON or YAML, Claude call
  failed, a Confluence page link that could not be read); `error` is the importer's message
- 504 `{ "error" }`: the import timed out (7 minutes)

The Custom API tab shows the result as a preview; "Use these endpoints" puts the checked endpoints
into the Saved API JSON editor, and the run goes through POST /api/run as before (section 4).

## 7. Production safety guard

Input files may set two optional booleans, both false when missing: "allowProduction" and "allowWrites".
The base URL's host is classified by agent/safety.ts (ui/host-class.mjs has the same rules for the UI):

- "local": localhost, 127.0.0.1, ::1, hosts ending in .local, host.docker.internal, 10.x, 172.16 to 172.31.x, 192.168.x
- "non-production": the host split on "." and "-" has a part equal to dev, test, qa, staging, stage, sandbox, uat or preprod
- "production": everything else (whole parts only, so latest.example.com and contest.io are production)

| Host | allowProduction | allowWrites | safety.mode | What runs |
|---|---|---|---|---|
| local or non-production | any | any | "full" | everything |
| production | false | any | "refused" | nothing; status "refused", requestsSent 0, exit 2 |
| production | true | false | "read-only" | GET, HEAD and OPTIONS endpoints without setup; the rest are skipped |
| production | true | true | "full" | everything, with the WARNING line |

summary.json:

- "safety": { "hostClass", "mode", "allowProduction", "allowWrites" }, on every run.
- "requestsSent": the number of requests the shared HTTP layer sent during the run (probe, setup and tests).
- "status" may be "refused". Then every endpoint has failureReason set to the refusal message,
  totals are 0, framework and allureReport are null.
- A skipped endpoint has skippedReason "skipped: read-only mode", probeStatus null, casesPlanned 0,
  specWritten false, passed 0 and failed 0. It is never counted as passed.

The guard is enforced in agent/http.ts, so it also covers createResource and the ctx fixture: in
read-only mode a POST, PUT, PATCH or DELETE throws ReadOnlyBlocked before it is sent, and a refused
config cannot create clients at all. AGENT_FORCE_PRODUCTION=1 (testing only) treats every host as
production; nothing makes a production host count as local or non-production.

UI server:

- POST /api/run answers 400 { "error": "<refusal message>" } for a production host without
  allowProduction true, before the agent is started.
- POST /api/inputs/save removes allowProduction and allowWrites before writing: production consent is
  given per run in the UI, never stored by the UI.
- GET /host-class.mjs serves ui/host-class.mjs to the page.

`npm run check:contract` checks out/summary.json against sections 2, 4, 5, 7 and 9, including testFramework, selection and model.

## 8. Login and hosted mode (additive)

Nothing in sections 1 to 7 changes. When `UI_USERS` is set (login on) and/or `HOSTED=1`:

- GET /api/session: `{ loginRequired, hosted, user, runsPerHour, forceProduction }`. `user` is null before login. The page shows
  the Sign in card while `loginRequired` is true and `user` is null, and the rest of the page only after.
  `forceProduction` is true when the server runs with `AGENT_FORCE_PRODUCTION=1` (testing only); the page then
  treats every host as production, like the server and the agent.
- POST /api/login `{ user, password }`: 200 `{ user }` plus the session cookie, or 401 `{ error }`.
  POST /api/logout clears it.
- With login on, every `/api/*` route except session, login and logout, and `/report` and `/allure`,
  answers 401 `{ "error": "Login required" }` without a valid cookie. The page reloads to the Sign in card on a 401.
- GET /api/state gains `yours` (the run in progress is this login's), `queued` (jobs waiting), `position`
  (this login's place in the queue or null), `hosted`, `user`. `startedAt`, `exitCode` and `hasSummary`
  describe this login's run only; `hasSummary` means this login has a finished run with a summary.
- POST /api/run with login on: 202 `{ started: true, runId }`, or 202 `{ queued: true, position, runId }`
  when another login's run is in progress; 409 when this login already has a run in progress or queued;
  429 `{ error }` over the hourly limit or when the queue is full; 400 with the local-address refusal
  message for a local or private host in hosted mode. Stream events `start` and `done` carry `runId`.
- /api/summary, /api/spec, /api/framework/download, /report and /allure serve this login's latest finished
  run, or `?run=<runId>` when that run is this login's. Another login's run is a 404.
- POST /api/stop by another login: 403. POST /api/inputs/save in hosted mode: 403.
- Hosted mode hides the "Allow write requests" checkbox: a production host is always read-only there.

## 9. Redaction and cleanup (additive)

On every run the summary also has:

- "redaction": { "mode": "standard" | "strict", "fields": <count of listed fields>, "replaced": <count> }.
  replaced counts every value the redaction layer (agent/redact.ts) replaced before it reached Claude
  (probe bodies, prompts) or the disk (probe files, evidence attachments). The console prints
  "Redaction: <mode>, N value(s) replaced before Claude and in evidence" in the summary block.
- "cleanup": { "created", "createdByTests", "deleted", "failed", "skippedNoDeleteEndpoint", "failures": [ "<reason>", ... ] }.
  created counts every resource made on the target API during the run (probe and tests): what
  createResource or a setup step made, plus every record a 2xx POST sent by the test code itself (or
  the probe) created on a POST endpoint that has a paired DELETE; createdByTests is how many of created
  came from such direct POSTs. deleted, failed and skippedNoDeleteEndpoint add up to created; failures
  has one line per failed deletion. A failed cleanup never fails the run and is never hidden: the console
  prints "Cleanup: created N (M by test code), deleted N, failed N, no delete endpoint N" (the bracket
  only when M > 0) and one "  cleanup failed: ..." line each.

Playwright reports carry the same numbers per test as annotations "redaction" (a count) and "cleanup"
(the totals as JSON); reports/pactum/status.json has redactionReplaced and cleanup per entry. The UI
does not read either field yet.

## 10. Model settings (additive, local mode only)

The first-launch setup card lets a person on their own machine pick the model provider and save a key.
Shared servers never take keys from the browser: with `HOSTED=1` or `UI_USERS` set the two POST routes
answer 403 and the page hides the card.

- GET /api/settings: `{ provider, model, hasKey, via, configured, editable, providers }`. `provider` is the
  current LLM_PROVIDER (default anthropic), `model` the model the next run will use, `hasKey` whether the
  provider's key is set in the environment, `via` "api" or "cli", `configured` whether a run can start
  (a key, or for anthropic the `claude` CLI found at server start), `editable` whether the POST routes are
  allowed, `providers` the list of `{ id, label, defaultModel, keyEnv }`. The key itself is never returned.
- POST /api/settings/verify `{ provider, key, model? }`: one minimal request to the provider. 200
  `{ ok, provider, model, error }`; `error` is a plain sentence naming the usual cause (wrong key, billing,
  model not found, rate limit, network) and never contains the key.
- POST /api/settings `{ provider, key, model? }`: verifies, then writes `LLM_PROVIDER=`, `LLM_MODEL=` and the
  provider's key line into `.env` (every other line kept, file created from `.env.example` when missing,
  mode 600) and reloads them for the next run. 200 with the same shape as GET, 400 when the key fails
  verification (with the verify error), 403 when not editable.
- The page shows the card when `configured` is false and `editable` is true, and a one-line status with a
  "Change" link otherwise.


## 11. Input validation, run history and evidence (additive)

The page accepts every auth type, roles, profiles and redaction settings. It no longer has a server-side
auth check of its own: the UI validates an input with the agent's own zod schema (`agent/config.ts`
through tsx) and resolves profiles with `agent/model.ts`, so the page and the CLI agree on what is valid.
The agent is unchanged; the UI reads the artifacts the agent already writes.

- POST /api/validate-input `{ json, selection? }`: 200 always (a bad input is a 200 with `ok: false`).
  `{ ok, problems: [{ path, message }], baseUrl, hostClass, mode, selection, dimensions, framework,
  auth: { type, roles, envNames, envMissing, oneRunValue }, redaction: { mode, fields }, endpoints, name }`.
  `path` is a dot path with array indexes (`endpoints[0].path`, `auth.roles.viewer.valueEnv`, `(root)` for
  text that is not JSON, `profile` when a selection is missing). `dimensions` is the profile's dimension
  map when the input has a profile. `baseUrl`, `hostClass` and `mode` are the resolved base URL and the
  safety guard's answer for it (same rules as `agent/safety.ts`, hosted and AGENT_FORCE_PRODUCTION
  included); they are null while problems remain. `envNames` are the `.env` variables the auth section
  reads, `envMissing` those the server's environment lacks (names only, never values), `oneRunValue` true
  when `valueEnv` is `CUSTOM_API_AUTH` for a header, query or cookie auth (the one value the page may type
  in, passed to that run only).
- POST /api/run now takes `{ json, authValue?, selection? }`. `selection` is the `--select` text
  (`env=staging,brand=alpha`) and reaches the agent as `AGENT_SELECT`. A failing validation is 400
  `{ error, problems }` with the same `problems` shape. A `oneRunValue` input without `authValue` is 400.
  In local mode the answer is now 202 `{ started: true, runId }` too, and every run (login or not) gets
  `runs/<runId>/` with its `input.json` and, when it ends, a snapshot of `summary.json`, `framework.zip`,
  `html/`, `allure-report/`, `generated/`, `results.json` (the Playwright JSON report) and `pactum/`
  (status and evidence files). Local mode keeps the newest 20 run folders; login mode keeps its TTL.
- GET /api/runs: the last 20 finished runs the caller may see (every run in local mode, this login's runs
  with login on), newest first: `[{ id, finishedAt, exitCode, status, inputFile, name, baseUrl,
  testFramework, findings, tests, failed, durationSec }]`. `findings` counts suspected API findings; fields
  are null when the run wrote no summary. `?run=<id>` on /api/summary, /api/spec, /api/framework/download,
  /report and /allure now also works in local mode for a listed run.
- GET /api/evidence?test=<test title>[&run=<id>]: `{ test, exchanges: [{ name, request: { method, path,
  role?, headers?, body? }, response: { status, headers?, body } | { error }, file? }] }`, the request and
  response pairs the agent recorded for that test, already redacted by the agent: decoded from the
  Playwright JSON report's inline attachments (the Allure metadata attachment is skipped), or read from
  `pactum/status.json` and its evidence files (`file` names the evidence file). An unknown title gives an
  empty list.
- GET /api/evidence?file=<relative path>[&run=<id>]: streams one evidence file. Only `reports/` of the live
  run, or `results.json` and `pactum/` of a run snapshot, with a `.json`, `.txt` or `.html` name; anything
  else (`..`, `input.json`, another run) is 403, a missing file 404. With login on, a run that is not the
  caller's is a 404 like the other `?run=` routes.
- All three routes are 401 without a session when login is on.

Page ids the tests rely on (`npm run test:ui`): `fwToggle` (framework), `cAuth` (auth type select, values
none, header, query, cookie, login), `profileBox` and `profileDims`, `redactMode` (hidden field holding the mode the Standard / Strict radio cards set) and `redactFields`,
`findings` (finding cards with `data-act="evidence" | "jira" | "md"` buttons), `runsBody` (run history),
`strip` (summary strip), plus every id section 10 and the settings test use.

## 12. Scope, checkpoint and resume (additive)

On every run the summary also has:

- "scope": { "mode": "fresh" | "resume" | "only-new", "endpoints": [ "<id>", ... ] | null,
  "reused": { "probes": <count>, "plans": <count>, "specs": <count> }, "resumable": <boolean>,
  "fakeModel": <boolean>, "concurrency": <count>, "testWorkers": <count> }.
  mode says how the run was scoped: "fresh" (the default, everything regenerated), "resume" (the last run
  of the same input continued from out/checkpoint.json) or "only-new" (only endpoints whose definition
  changed were regenerated). endpoints is the --endpoints list when one was given, else null; the
  summary's "endpoints" array then holds only those. reused counts the probes, plans and specs taken from
  the checkpoint. resumable is true only on a run the budget stopped (status "stopped-budget", or
  "no-tests" when it stopped before the first spec) whose checkpoint can be continued with --resume; the
  console prints "stopped at budget: run again with --resume to continue" right after "STOPPED: budget
  reached" and again in the summary block. fakeModel is true only for FAKE_MODEL=1 test runs (never in
  hosted mode); such a run proves the pipeline, not the model, and the UI may label it.
- Per-endpoint console lines keep their shape. An endpoint taken from the checkpoint prints
  "<id> OK <status> (from checkpoint)", "<id> OK <n> cases (from checkpoint)" or
  "<id> OK written generated/<id>.spec.ts (from checkpoint)" in the matching phase.
- Right after the model line the agent may print "resume: N of M endpoints already done (reusing P probes,
  Q plans, N specs)" (or "only-new: ..."), "endpoints: a, b" for a restricted run, and in the summary block
  "Scope: <mode>[, endpoints a, b][, reused P probes, Q plans, N specs]".

out/checkpoint.json itself (agent/checkpoint.ts) is not read by the UI.

## 13. Exit codes and export result (additive)

The agent's exit code is 0 (completed, nothing fails it), 1 (findings: at least one failed test, with
`--fail-on finding`, the default) or 2 (tool or setup error: bad input or flags, refused host, no model,
no tests, budget stop, an endpoint that could not be tested, a failed framework export, or a crash). The
"done" event carries it; the page shows 0 and 1 as a completed run.

With `--fail-on skipped` a run also exits 1 when any test or sheet case did not run (skipped, blocked,
manual); see section 16. `out/summary.json` also has `exitCode` (the same number), `failOn` ("finding",
"skipped" or "none") and
`frameworkError` (null, or why the export failed; `framework` is then null). The summary is written
before the framework export and rewritten after it, so a failed export never loses the run's results.
The console's summary block ends with `Exit code: <n>`.

## 14. Schema version, response schemas (additive)

`out/summary.json` starts with `schemaVersion: 1`. It is raised only when a field changes meaning or is
removed; new fields do not raise it, so a reader can accept any summary whose `schemaVersion` it knows.

An endpoint in the input may carry `responseSchema: { status, schema }`: the documented success response
(the OpenAPI importer fills it in; `schema` is a JSON Schema subset with `type`, `nullable`, `properties`,
`required`, `items` and `enum`). Each summary endpoint then has `responseSchemaIssues`: `null` without a
schema or when the probe status is not the documented one, else a list (at most 20) of
`"<path>: <what>"` lines where the probe response breaks the schema (`[]` when it matches). The console
prints one line per endpoint with issues.

## 14a. Coverage, images and test options (additive, extends section 15)

Sheet cases: a test that passed while some clause of the case's expected result has no assertion is
`partially covered`, never `passed`; a test whose probe contradicted a clause of the sheet is `needs review`
with `expected ..., actual ...` in the reason. Both are in `summary.testCases.cases[].status`, the
traceability files and the UI card.

- `summary.testCases.partiallyCovered`: count of `partially covered` cases (missing in older summaries;
  treat as 0). `automated` counts passed, partially covered and failed cases. The case statuses are
  `passed`, `partially covered`, `failed`, `needs review`, `not automated`.
- The SUMMARY line reads `Test cases: <rows> in the sheet: <p> passed, <c> partially covered, <f> failed,
  <r> need review, <u> not automated; ...`.
- Allure: such tests also carry `tag=partially covered` (or `tag=needs review`), `coverage=partial` (or
  `needs-review`) and `notAsserted=clause <n>, ...`.
- GENERATING may read `<id> OK written generated/<id>.spec.ts (<n> test(s) dropped by the static gate, the
  rest kept)`; each dropped sheet case is `not automated` with `static gate: <its own reasons>`.
- Plans in the checkpoint and summary may carry, per case, `statusCodes` (the sheet's 4xx list),
  `crossCall` (compares several calls in one test; never a serial file), `contentType` (the response
  format the sheet names, e.g. `application/json`, `text/plain`), and `clauses: [{ n, text, status: asserted |
  not-asserted | probe-disagrees, via?, check?, reason?, expected?, actual? }]`, and per plan
  `notAutomated: [{ caseId?, title, reason }]`.
- Probe results (`out/probes/<id>.json`) may carry `binary: { bytes, signature, signatureHex }` for a body
  that is not text (no `body`/`bodyText` then) and `responseHeaders` (content-type, cache-control,
  content-length, content-disposition, etag, last-modified).
- Input endpoints may carry `errorStatuses: [400-499]`, `allowInvalidInput: true` and `stableData: true`.
  The UI's **Extra tests** options set the last two per endpoint in the run's JSON. The CLI flags
  `--allow-invalid-input [ids]` and `--stable-data [ids]` do the same (no ids: every endpoint; an unknown
  id is a setup error, exit 2).
- `baseUrl` may have a path; endpoint paths are joined after it everywhere.

## 15. Test case sheets (additive)

A run may automate the team's test case sheet: `--test-cases <file>` (and `--test-cases-mode sheet-only |
sheet-plus-agent`), or `testCases: { file, mode? }` in the input (file relative to the input file). The
default mode is `sheet-plus-agent`. A sheet that cannot be read is a setup error: `test case sheet: <why>`
and exit 2.

Test titles: a sheet case is `[<ID>] [<type>] <Title>`, an agent suggestion next to a sheet is
`[agent] [<type>] ...`, and a case marked needs review is `[<ID>] [needs-review] <Title>` (Playwright
`test.fixme` with a `needs-review` annotation holding the reason, Pactum a pending `it`). The type tag
keeps every gate rule of section 1. Allure results carry `caseId=<ID>` and `tag=<ID>` plus
`tag=test-case-sheet`, or `tag=agent-suggestion`.

Console, after the PROBING header lines:

```
test cases: <n> from <file or link> (<csv|tsv|xlsx|jira|confluence|zephyr|robot>, <mode>): <x> matched (<a> by the Endpoint column, <b> by the steps, <c> by the AI), <y> not matched
  sheet warning row <r>: <message>          (at most 20)
  not matched: <ID>: <reason>
test cases: sheet-only, <k> endpoints with cases in scope: <ids>     (sheet-only only)
```

The model's matching call prints `[claude] match test-cases ...` like every call. PLANNING lines read
`<id> OK <n> cases (<s> from the sheet, <a> agent suggestions[, <r> needs review])`. The SUMMARY ends with
`Test cases: <rows> in the sheet: <p> passed, <f> failed, <r> need review, <u> not automated; <a> agent
suggestion(s); traceability in out/traceability.csv and out/traceability.xlsx`, then one line per case that
did not pass.

`out/summary.json` gets `testCases`: `null` without a sheet, else

```
{ file, mode, format, columns: { <field>: <header> }, rows, automated, passed, failed, needsReview,
  notAutomated, agentSuggestions, warnings: [string], traceability: { csv, xlsx },
  assertionCoverage: { asserted, clauses, percent|null },
  cases: [{ id, title, endpoint|null, testFile|null, status, reason, coverage|null, asserted, clauses,
            jira|null, confluence|null }] }
```

`status` is `passed`, `failed`, `needs review` or `not automated`, plus (section 16) `partially covered`,
`skipped`, `manual`, `blocked`, `known issue` and `unexpected pass`; `cases` lists every sheet row in sheet
order. `out/traceability.csv` (CRLF, cells starting with `= + - @` prefixed with `'`) and
`out/traceability.xlsx` have the columns ID, Title, Endpoint, Test file, Status, Reason code, Coverage, Reason, Jira,
Confluence, with agent suggestions after the sheet rows (ID `agent`). `testFile` is null / blank unless a
runnable test automates the case. Reasons are complete (never shortened). `coverage` is
`<asserted>/<clauses> (<percent>%)` for a case with a test, else null. `assertionCoverage` (missing in older
summaries) counts every clause of every sheet case; a case without a test counts as not asserted;
`percent` is rounded to one decimal, null with no clauses. The SUMMARY line adds `; assertion coverage
<p>% (<a> of <c> expected-result clauses asserted)` before `; traceability in ...` when there are clauses. The exported framework holds `traceability.csv`.

UI server routes:
- `POST /api/test-cases/preview` `{ name, content | base64, json? }`: the parsed sheet,
  `{ format, columns: { <field>: { label, header } }, ignored, count, matched, rows: [{ id, row, title,
  endpoint, matchedBy, expected, warnings }], warnings, rowWarnings }`, or 400 with `error`.
- `GET /api/test-cases/template`: `input/test-cases-template.csv` as a download.
- `POST /api/run` accepts `testCases: { name, content | base64, mode }`. The server checks the sheet with
  the agent's parser, saves it as `runs/<id>/test-cases.<ext>` and passes `--test-cases`. Without an upload,
  an input's `testCases.file` must be a sheet inside `input/`; anything else is a 400.
- `GET /api/traceability?format=csv|xlsx[&run=<id>]`: the run's traceability file (404 without one).
  Run snapshots keep `traceability.csv` and `traceability.xlsx`.

### 15a. Test cases from a link (additive)

`--test-cases` also takes a Jira issue, filter or search link, a Confluence page link, a Zephyr Scale test
case link, `jql: <JQL>`, plain JQL, or `zephyr: <keys | project = KEY>`; the input may hold
`testCases: { link, mode? }` instead of `file` (one of the two). The agent reads the cases live
(agent/atlassian.ts) with the credentials in `.env` (`ATLASSIAN_BASE_URL`, `ATLASSIAN_EMAIL`,
`ATLASSIAN_API_TOKEN`, optional `ATLASSIAN_DEPLOYMENT`, `CONFLUENCE_BASE_URL`, `XRAY_CLIENT_ID`,
`XRAY_CLIENT_SECRET`, `XRAY_BASE_URL`, `ZEPHYR_API_TOKEN`, `ZEPHYR_BASE_URL`) and then treats them exactly
as sheet rows. A link that cannot be read is a setup error: `test case link: <why>` and exit 2. The console
line reads `test cases: <n> from <link> (<jira|confluence|zephyr>, <mode>): ...`.

`summary.testCases` then has `file: <the link as given>`, `format: "jira" | "confluence" | "zephyr"` and
`source: { kind, label, steps }` (`steps`: `"Xray Cloud"`, `"Xray Data Center"`, `"Zephyr Scale Cloud"`,
`"Zephyr Scale Data Center"` or null); for a sheet file `source` is null. `columns` names where each field
came from (`"Jira key"`, `"Description (\"Expected result\" part)"`, a custom field name, ...).

UI server routes:
- `GET /api/atlassian`: `{ configured, baseUrl, confluenceUrl, deployment, email, hasToken, xray, zephyr,
  error, editable }`. Never a token or secret.
- `POST /api/atlassian` `{ baseUrl, email?, token?, confluenceUrl?, xrayClientId?, xrayClientSecret?,
  zephyrToken? }` (personal machine only, else 403). An empty secret field keeps the saved value. The
  credentials are checked first with one read (`/rest/api/3/myself` on Cloud, `/rest/api/2/myself` on Data
  Center); 400 with a plain `error` when that fails, nothing written. On success the values are written to
  `.env` (mode 600) and the answer is the GET shape plus `user` (the display name).
- `POST /api/test-cases/preview` also accepts `{ link, json? }` (or `content` that is one URL): the same
  preview shape plus `source: { kind, label, steps }`, or 400 with `error`.
- `POST /api/run` accepts `testCases: { link, mode }`. The server checks the link without a request (set up,
  on the configured site) and passes `--test-cases <link>`; an input's `testCases.link` works the same way.

Safety: only the configured Atlassian site, the Confluence site and the Xray / Zephyr Scale API hosts
(vendor hosts, or loopback) are called; any other link host is refused before a request; redirects are not
followed; HTTPS unless loopback; 1000 cases, 100 per page, 10 MB per response, 2500 requests and 30 s per
request; 429 and 503 retried 3 times after `Retry-After` (at most 60 s). Every message is redacted of the
tokens, which are also removed from the test runner's and the model CLI's environment.

### 15b. Test cases from Robot Framework suites (additive)

`--test-cases` also takes a `.robot` file or a folder of them, and the input's `testCases.file` may name a
`.robot` file. agent/robot.ts reads each suite (and the `.resource` and YAML variable files it imports,
nothing else) without running it, and turns every Robot test, and every data row of a templated test, into
one case that then goes through the sheet path unchanged. The console line reads
`test cases: <n> from <file or folder> (robot, <mode>): ...`; `summary.testCases.format` is `"robot"`,
`source` is null, and `columns` says where each field came from (`"Robot test name"`, ...). Case IDs come
from an `id:<ID>` tag, else `<SUITE>-<nn>` (`-<row>` added for a template row).

`POST /api/test-cases/preview` and `POST /api/run` accept a `.robot` upload (`name` ending in `.robot`);
only that file is read, so keywords from its resource files stay as text with a warning. The run saves it
as `runs/<id>/test-cases.robot`. `POST /api/import` accepts `type: "robot"` (agent/importers/robot.ts).

## 16. Statuses, skip reason codes and known issues (additive)

Reason codes (`agent/test-data.ts` REASON_CODES): `MISSING_TEST_DATA`, `DATA_NOT_ON_ENV`,
`ENV_UNAVAILABLE`, `MANUAL`, `MANUAL_VISUAL`, `SPEC_UNCLEAR`, `KNOWN_ISSUE`. Skip and known-issue reasons
start with their code (`DATA_NOT_ON_ENV: not on this environment (local) ...`).

Input: `testData` (a file relative to the input) or `--test-data <file>`: `{ environment?, values: { NAME:
value }, lookup?: { endpointId, query? } }`; `lookup.endpointId` must be a GET endpoint of the input, else
a setup error (exit 2). Sheet columns `knownIssue`, `requiredData` and `automation` (section 15
`columns`). `--fail-on` accepts `none`, `finding` (default) and `skipped`.

Test titles: a declared skip (missing placeholder value, manual) is `[<ID>] [skipped] <Title>` or
`[<ID>] [manual] <Title>` (Playwright `test.fixme` with a `skip-reason` annotation, Pactum a pending `it`).
Known issue tests keep their type tag and are marked expected to fail (Playwright `test.fail(true,
"KNOWN_ISSUE <key>...")`, Pactum `knownIssue("KNOWN_ISSUE <key>...", ...)`); a required-data check skips
the test at run time with a `DATA_NOT_ON_ENV` or `ENV_UNAVAILABLE` reason. Allure: a known issue that
failed as expected has `tag=known issue` and an `issue` label with the Jira key.

`out/summary.json` (all missing in older summaries; treat as 0 / []):

```
totals: { ..., skipped, knownIssues, skippedByCode: { <code>: n } }
endpoints[]: { ..., skipped, knownIssues }
skippedTests: [{ endpointId, testTitle, reasonCode, reason, when: "run" | "plan" }]
knownIssues: [{ endpointId, testTitle, reason, actualStatus, error }]
testCases: { ..., partiallyCovered, skipped, manual, blocked, knownIssues, unexpectedPasses,
             cases: [{ ..., reasonCode|null }] }
```

`totals.passed` never includes skipped tests or known issues: `passed + failed + blocked (run time) +
knownIssues === testsGenerated`. `skippedTests` holds run-time skips (`when: "run"`, blocked) and
placeholders the agent wrote at planning (`when: "plan"`, skipped or manual). A known issue that failed as
expected is not a finding. A known issue whose test passed is a finding with `error` starting `UNEXPECTED
PASS` and classification `needs review`.

Console SUMMARY: `Endpoints: <n>, specs written: <w>, tests: <t>, passed: <p>, failed: <f>, skipped: <s>,
known issues: <k>`, then when present `<k> known issue(s) (failed as expected, not counted as passed)` and
`<s> skipped (did not run, not counted as passed)` with one `  - <title>: <reason>` line each.

UI: tiles **Skipped** (warning colour) and **Known issues** (purple) next to Passed and Failed; the pass
bar's total includes them; the findings card lists known issues and skipped tests with their code and
reason; the test case table has the Reason code column and a tile per status.

## 17. Probe redesign: the sheet decides the status, case probes, documented 5xx (additive)

- `testCases.cases[].status` may be `"accepted 5xx"`: a sheet case marked documented (`Documented 5xx`
  column or `@documented-5xx`) whose test passed with exactly the sheet's 5xx. `testCases.accepted5xx` and
  `totals.accepted5xx` count them (0 when none). An accepted 5xx is never a finding. Its test passed, so it
  counts in `totals.passed` and in `totals.accepted5xx`; in `testCases` it counts in `accepted5xx`, not in
  `passed`. The UI shows it in its own **Accepted 5xx** tile and list.
- `accepted5xx`: array, `[{ endpointId, testTitle, status }]`, one per passing accepted case.
- `probeWarnings`: array, `[{ endpointId, caseId | null, testTitle | null, message }]`. One per endpoint
  whose probe was not usable but was planned from the sheet, and one per sheet case whose expected status
  differs from what the probe saw. Shown before the results in the console and in the findings card.
- `caseProbes`: `null` when no sheet case has its own path, else `{ cap, sent, results, notProbed }`.
  `results[]`: `{ caseId, endpointId, request, status, usable }` where `request` is always `GET <path>`
  (`sent <= cap`). `notProbed[]`: `{ caseId, endpointId, reason }` (a write, a path that needs setup, the
  cap).
- `endpoints[]` gain `probeUsable` (boolean) and `plannedFromSheet` (boolean; true only when the probe was
  not usable and the endpoint was planned from sheet cases, `skipped` stays false).
- Console lines (in this order, after `cleanup:`): `case probes: N sheet case(s) with their own request,
  cap C (GET only, never setup or writes)`, then `  case <ID> (<endpoint>) OK <status>` /
  `answered <status>` / `not probed: <reason>`, then `<endpoint> WARNING probe not usable (<status>):
  planning the team's cases from the sheet, with the statuses it names`. In the summary block:
  `N accepted 5xx (documented by the team, passed)` and `N probe warnings (...)`, each followed by
  indented lines.
- Traceability: the Status column may be `accepted 5xx`; a failed case's reason ends with
  `probe warning before the run: <message>` when one applied.


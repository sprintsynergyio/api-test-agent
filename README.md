<h1 align="center">API Test Agent</h1>

<p align="center">
  <strong>Point it at an API. Get a tested, runnable API test suite back.</strong><br/>
  <strong>Probe • Plan • Generate • Run • Report</strong><br/>
  <sub>Playwright or Pactum tests written by Claude or OpenAI, checked by a static gate, run against your API, with suspected API bugs flagged and a standalone framework to keep.</sub>
</p>

<p align="center">
  <a href="https://github.com/sprintsynergyio/api-test-agent/actions/workflows/ci.yml"><img src="https://github.com/sprintsynergyio/api-test-agent/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white" alt="Node 22 or newer" />
  <img src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="macOS, Windows and Linux" />
  <a href="https://x.com/sprintsynergyhq"><img src="https://img.shields.io/badge/X-@sprintsynergyhq-000000" alt="Follow on X" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> · <a href="#features">Features</a> · <a href="#how-it-works">How it works</a> · <a href="#usage">Usage</a> · <a href="#configuration">Configuration</a> · <a href="docs/TEAM-SETUP.md">Team setup</a> · <a href="https://sprintsynergy.com">SprintSynergy</a>
</p>

<p align="center">
  Daily notes on Playwright testing and AI-written test suites: <a href="https://x.com/sprintsynergyhq">@sprintsynergyhq</a>
</p>
---

Every API needs the same tests written by hand: status codes, response schemas, required fields, invalid input, missing auth, wrong role. Again and again, for every endpoint.

**API Test Agent writes them for you.** Give it a base URL and a list of endpoints (or import them from OpenAPI, Postman, cURL, HAR or a ticket). It calls each endpoint once to see how the API really responds, has a model (Claude or OpenAI) plan the test cases and write one spec file per endpoint, rejects any spec that fails a static gate, runs the suite, and classifies every failure. You get the findings with request and response evidence, plus a standalone test project you can download and run anywhere.

API Test Agent is a SprintSynergy product, built and maintained by [SprintSynergy](https://sprintsynergy.com).

<table>
<tr>
<td width="33%" valign="top">

### Real tests, not drafts

Playwright (TypeScript) or Pactum (Mocha). Happy path, schema, invalid-input, auth and `[authz]` role tests, each one typechecked and passed through the static gate before it is kept.

</td>
<td width="33%" valign="top">

### Findings you can file

A failed test is a **suspected API finding** when the API returned a 5xx, or a 2xx to a bad request. Each comes with its request and response, and **Copy as Jira ticket** in the UI.

</td>
<td width="33%" valign="top">

### Yours to keep

Every run exports a standalone project (`frameworks/<name>/`, `out/framework.zip`) that runs with `npm install` and `npm test`, outside this repo.

</td>
</tr>
</table>

<p align="center">
  <img src=".github/assets/demo.gif" alt="API Test Agent UI: generate tests, watch the probe, plan, generation and test run, then review the local shop API findings" width="1100" />
  <br/><sub>A real run against the bundled local shop API, using Claude via Claude Code login. Edited for length: 22 tests, 20 passed, 2 suspected API bugs.</sub>
</p>

---

## Quick Start

You need Node 22 or newer (macOS, Windows or Linux) and git.

```bash
git clone https://github.com/sprintsynergyio/api-test-agent.git
cd api-test-agent
npm ci
cp .env.example .env          # public demo values only, so the demos work as they are
```

Playwright browsers are not needed: the tests only use Playwright's API client.

### Try it in a minute, no model key

The repo ships a local shop API with planted bugs. `FAKE_MODEL=1` swaps the model for a built-in offline stand-in (the mode CI uses), so you can watch the whole pipeline without a key:

```bash
npm run api:local                                   # terminal 1: local shop API on http://localhost:4000
FAKE_MODEL=1 npm run agent input/local-shop.json    # terminal 2 (macOS / Linux / Git Bash)
```

On Windows PowerShell use `$env:FAKE_MODEL="1"; npm run agent input/local-shop.json`. The run prints five phases and ends with a summary such as `1 suspected API finding: [auth] delete-product rejects a request without auth: expected 401|403, got 204`, and exits with code 1 because a finding fails the run.

### Run it for real

Pick one model provider (see [Model providers](#model-providers)):

- **Claude Code login.** If `claude` is installed and logged in, no key is needed. See [Use Claude Code instead of an API key](#use-claude-code-instead-of-an-api-key).
- **API key.** Start the UI and paste a Claude or OpenAI key once; it is checked and saved to `.env` on your machine.

```bash
npm run api:local     # the demo API (skip it for your own API)
npm run ui            # then open http://localhost:3000
```

In the UI pick `local-shop.json` on the **Saved** tab and click **Generate tests**. From the terminal it is `npm run agent input/local-shop.json`. To point it at your own API, see [Point it at another API](#point-it-at-another-api).

Check the install at any time with `npm run typecheck` and `npm run test:template` (4 hand-written tests against the public Restful Booker API). New to the repo? The step-by-step guide with expected output is [docs/TEAM-SETUP.md](docs/TEAM-SETUP.md).

---

## Features

### Inputs

- **Importers:** OpenAPI or Swagger, Postman, cURL, HAR, and ticket text or a Confluence page link. Credentials are dropped on import, and nothing is dropped silently. See [Importers](#importers).
- **Test case sheets:** already have manual test cases in CSV or Excel, or in Jira, Confluence, Xray or Zephyr Scale? The agent automates exactly those, one test per row, so every result maps back to the sheet. See [Test case sheets](#test-case-sheets).
- **Robot Framework suites:** have API tests in Robot Framework with RequestsLibrary? Point the agent at the `.robot` files or their folder. Each Robot test becomes a Playwright (or Pactum) test with its own traceability row, and every Robot check is tracked as covered or not. See [Robot Framework suites](#robot-framework-suites).
- **Real-world APIs:** nested paths with several ids, query parameters, per-endpoint headers, setup chains that create the data a test needs, and a profile block for environments, brands and regions (`--select env=staging,brand=alpha,region=eu`), so one export serves every combination.
- **Auth:** fixed header, API key in the query string, cookie, or a login call that fetches a token (cached, refreshed once on 401), plus extra roles for permission tests (`[authz]`).

### Output

- **Two frameworks:** Playwright (TypeScript) and Pactum (Mocha). Same plan, same gate, same findings. An optional client layer (`"layout": "clients"`, Playwright only for now) writes client classes with one method per endpoint.
- **Reports:** Playwright HTML report, an Allure 3 report (no Java needed) with every request and response attached and the auth header redacted, and `out/summary.json` for pipelines.
- **CI-ready exit codes:** 0 clean, 1 findings, 2 tool or setup error. See [Exit codes](#exit-codes).
- **Scale:** `--resume` after a budget stop, `--only-new` to regenerate only changed endpoints, a per-run model call budget and concurrency limits.

### Safety

- **Production guard:** production hosts are refused unless you say so, and then run read-only. Local, private and `staging`-style hosts run in full. Loopback (127/8), link-local (169.254/16), CGNAT (100.64/10) and private IPv6 count as local; a host name is also resolved, and one that points at a local address never gets looser rules by DNS.
- **Redaction before anything reaches the model:** emails, phones, card numbers, tokens, IPs and secret-looking fields are replaced; optional field list and a strict mode that keeps only the shape. UUIDs are ids, not personal data: a fixed test value such as `00000000-0000-0000-0000-000000000000` reaches the plan and the tests unchanged (credential-named fields and headers are still hidden whatever they hold).
- **Prompt safety:** API responses, imported specs and ticket text go to the model inside marked untrusted-data blocks with an instruction to treat them as data only, and the test process never sees the model provider keys (`.env` is parsed into a private object, only the auth variables the input names are used).
- **Generated code is untrusted:** the static gate allows no import but the `ctx` fixture (plus the run's own client files with the client layer), no `fs`, `child_process`, `fetch`, `eval` or `process`, so every request goes through the guarded client. See [Test rules](#test-rules).
- **Test data cleanup:** after each test (and after the probe), the records it made through `ctx.createResource` / `ctx.setup`, and its own 2xx POSTs, are deleted through the same guarded client, when the input has a DELETE for them (matched by path, or `setup.cleanup`). Without one they are counted as `no delete endpoint`, and a DELETE that fails is counted as `failed`, in `summary.json` `cleanup`; nothing is hidden, but nothing is retried either.

### Run it your way

- **Model providers:** Claude (API key or your Claude Code login) or OpenAI. Set once from the UI on your own machine.
- **Terminal or browser UI:** the same pipeline from `npm run agent` or `npm run ui`.
- **Hosted mode** for a shared server: login, per-user runs, rate limits, local hosts refused. See [docs/HOSTING.md](docs/HOSTING.md).
- **Eval harness:** a local demo API with planted bugs and `npm run eval` to measure detection, false alarms and flakiness per provider. See [Results so far](#results-so-far).

---

## How it works

```
  input file / import / test case sheet
                  │
  1. PROBING      call each endpoint once and record how the API really answers
                  │   (status, headers, body shape; redacted before any model sees it)
  2. PLANNING     the model plans test cases per endpoint:
                  │   happy, schema, invalid-input, auth, authz (or your sheet's rows)
  3. GENERATING   the model writes one spec per endpoint; each must pass the static gate
                  │   (rules + TypeScript typecheck), else it is retried once with the reasons
  4. RUNNING      the suite runs against the API through the guarded client
                  │
  5. SUMMARY      every failure classified: suspected API finding or needs review;
                      reports, out/summary.json and a standalone framework export
```

The agent prints these five phases as it goes. A run on a 5-endpoint API makes about 10 model calls (two per endpoint, plus one retry each when the static gate rejects a spec). The rules every generated test must follow are below.

### Test rules

Every generated spec must pass the static gate (`agent/validate.ts`) before it is kept. The gate runs inside the GENERATING phase, right after the model returns a spec and before anything is written to `generated/`: it checks the rules below and runs a TypeScript typecheck on the candidate. If it fails, generation is retried once with the reasons. If it fails again, only the tests the gate rejected are dropped and the rest of the file is kept (`OK written ... (2 tests dropped by the static gate, the rest kept)`); each dropped case is **not automated** with its own reason. Only a problem with the file itself (a forbidden import, code outside the tests) rejects the whole spec, and then the console shows `FAILED static gate: <reasons>` for that endpoint, with each sheet case still getting its own reason. The same name is used in the code, the console output and this document.

- No hardcoded hosts: paths are relative, and the base URL comes from the fixture.
- Expected status: the sheet's code when it names one (a 5xx only when the row is a documented 5xx, then exactly that code), else the probe's 2xx; see The sheet decides the expected status.
- No `process.env` in tests: everything comes from the `ctx` fixture.
- Assert status codes, field presence and field types. Assert exact values only for data the test itself sent.
- Nothing hides errors: no `test.only`, no `test.skip`, no empty or swallowing `catch`, no `.catch()`.
- Generated code is untrusted: the only import allowed is the ctx file, and the gate rejects `require`, dynamic `import()`, `eval`, `Function`, `process`, `globalThis`, `fetch`, Node built-in modules (`child_process`, `fs`, `net`, `http`, ...) and any Playwright fixture other than `ctx`. Every request goes through `ctx`, so the safety guard sees it.
- Never expect a 5xx. A 5xx on bad input fails the test, and that is reported as a suspected API bug. Expectations are never changed to match a bug.
- Every test title starts with its type (`[happy]`, `[schema]`, `[invalid-input]`, `[auth]`, or `[authz]` when the input has a second role), records the real status before asserting, and the file must typecheck.
- With `"layout": "clients"` a spec may also import the client and data files the agent wrote for that run, every request must go through the endpoint's client class, and a direct `ctx.api.get(...)` is rejected.
- Response format: when a sheet case's expected result names one (`Content-Type application/json`, `a JSON error`, `plain text`, `image/png`), the test asserts the Content-Type header (`toContain('json')` for any JSON type, else the media type), and a test for a format that is not JSON never calls `response.json()` (it reads `response.text()` or `response.body()`). A format that is ruled out (`not JSON`) or describes the request (`send a JSON body`) is ignored.
- Responses that are not JSON (images, PDFs, files): a happy or schema test checks headers (`Content-Type`, `Cache-Control`, `Content-Length`), the body size (`(await response.body()).length > 0`) or the file signature (PNG `89504E47`, JPEG `FFD8FF`, GIF, WebP, PDF), never `response.json()`. The probe reads such a body as bytes and records its type, size, signature and headers for the prompts.
- invalid-input asserts the 4xx range, plus the sheet's own codes when it lists them (`expect([400, 404]).toContain(response.status())`).
- Tests that compare several calls (a paging walk, totals across pages, no item on two pages) are allowed only when the endpoint's data is stable: a read-only GET with nothing in the run writing the same resource, or `stableData` on. Each such case is one test that sends every call it compares, so no test depends on another or on the order tests run in. Serial mode (`test.describe.configure({ mode: 'serial' })`, `test.describe.serial`) is rejected by the gate: in serial mode one failure skips every later test in the file. On an endpoint that changes data they are refused, and a sheet case that asks for one is **needs review** with how to turn Stable data on.
- Sheet cases mark each checked clause with `// covers clause N` before its assertion; the agent reads these to report coverage, so a clause with no comment and no `expect` is reported as not asserted.

A failed test is a **suspected API finding** when the API returned a 5xx, or returned 2xx to an invalid-input or auth test. Anything else is marked **needs review**.

---

## Usage

### From the terminal

```
npm run api:local                      # local shop API on http://localhost:4000 (two planted bugs)
npm run agent input/local-shop.json    # any input file works
```

Flags after the input file (use `npm run agent -- <input> <flags>`):

| Flag | What it does |
|---|---|
| `--resume` | continue the last run of the same input from `out/checkpoint.json`: probes, plans and specs already made are reused, only the rest costs model calls. A run that stopped at the budget prints `stopped at budget: run again with --resume to continue` |
| `--only-new` | after you change the input file, regenerate only the endpoints whose definition changed (id, method, path, body, query, headers, setup); the rest is kept and every spec runs |
| `--endpoints a,b` | restrict the run to these endpoint ids |
| `--budget N` | model calls allowed in this run (overrides `MAX_CLAUDE_CALLS`, default 60) |
| `--concurrency N` | plans and generations in flight at once (default 3, max 8) |
| `--test-workers N` | Playwright workers for the test run (default 1: the tests share one live API, so data-dependent tests may need 1; Pactum runs one at a time and says so) |
| `--select k=v,...` | pick the profile dimensions (see Profiles) |

The agent prints five phases (PROBING, PLANNING, GENERATING, RUNNING TESTS, SUMMARY) and writes:

- `generated/<endpointId>.spec.ts`: the generated tests
- `reports/html/`: the Playwright HTML report
- `reports/allure-report/`: the Allure 3 report (no Java needed), with every request and response attached and the auth header redacted. Open it with `npm run allure`.
- `out/summary.json`: totals, per-endpoint results and findings
- `frameworks/<name>/` and `out/framework.zip`: the standalone project (see below)

### From the UI

```
npm run api:local
npm run ui            # then open http://localhost:3000
```

- **Saved** tab: pick an input file from `input/` (or edit its JSON) and click **Generate tests**. Inputs with a profile get one dropdown per dimension; the page shows which `.env` variables the auth section reads. The log streams live, then the page shows the findings with their request and response evidence (**Copy as Jira ticket**, **Copy as Markdown**), the generated code, **Open Playwright report**, and **Download framework (.zip)**. **Recent runs** keeps the last 20.
- **Build** tab: enter a name, base URL, auth (header, query parameter, cookie or a login call, plus optional roles for permission tests) and endpoints in a form. A header, query or cookie value typed here is passed to that one run through an environment variable and is never written to disk; login credentials and role values are read from `.env`. **Save as input file** stores the config (without any auth value) in `input/<name>.json`.
- **Import** tab: pick a **Source** to import the endpoints (see Importers).
- **Run options**: the framework (Playwright or Pactum), redaction (standard or strict, plus extra fields to hide), and an optional **Test cases** sheet to automate (see Test case sheets).

### Exit codes

`npm run agent` exits with a code a CI pipeline can act on, in the same style as the other SprintSynergy tools:

| Code | Meaning |
|---|---|
| `0` | The run completed and nothing fails it: no failed tests, or `--fail-on none`. Skipped tests and known issues that failed as expected do not fail the run unless you ask for it (below) |
| `1` | Findings: at least one failed test (a suspected API finding or a failure that needs review) or an unexpected pass (a known issue whose test passed), with `--fail-on finding` (the default). With `--fail-on skipped`, also any test or sheet case that did not run (skipped, blocked, manual) |
| `2` | Tool or setup error: bad input or flags, a refused host, no model set up, no tests generated, a budget stop, an endpoint that could not be tested, a failed framework export, or a crash |

`--fail-on none` still reports every finding in the console and `out/summary.json`; only the exit code changes.

**CI policy for skips.** By default a skipped or blocked test does not fail the pipeline, but it is never
counted as passed: the console, `out/summary.json` (`totals.skipped`, `skippedTests`), the traceability
files and the dashboard show every one with its reason code. Use `--fail-on skipped` in the pipeline that
must prove full coverage (for example the release gate), and the default `--fail-on finding` for nightly
runs against shared environments where some data comes and goes. Known issues that fail as expected
never fail the run; when one starts passing the run fails (exit 1), so someone closes the bug and removes
the marker.

`out/summary.json` is written before the framework export and holds `exitCode`, `failOn` and, when the export failed, `frameworkError`, so a failed export never loses the results.

### Importers

Instead of writing the input file by hand, import the endpoints from something you already have. In the UI: **Import** tab, **Source**. From the terminal (prints `{ input, skipped, warnings }` as JSON; save `input` as an input file):

```
npm run -s import postman < collection.json
```

| Type | Source |
|---|---|
| `postman` | Postman collection v2.0 or v2.1: nested folders, collection variables, auth blocks |
| `openapi` | OpenAPI 3.x or Swagger 2.0, JSON or YAML. The body comes from the example, else from the schema's required fields |
| `curl` | One or more curl commands pasted together |
| `har` | A browser network capture (Save all as HAR). Requests are grouped by method and path, ids become `{id}` |
| `robot` | A Robot Framework suite (RequestsLibrary, or the basics of RESTinstance). Every request its tests and keywords send becomes an endpoint; requests to the same route are merged, and the sample body comes from a test that expects success |
| `text` | A Jira ticket or Confluence page, pasted as text, or a Confluence page link (read with the Jira and Confluence settings in `.env`, see Test cases from links). Claude extracts the endpoints (at most 2 calls, not counted in the run budget) |

- **Nothing is dropped silently.** Every request becomes an endpoint or a skipped entry with a reason: another origin than the base URL (the most common origin), an unresolved variable in the URL (`{{baseUrl}}` with no value, `$VAR`), a non-JSON body, or a method other than GET, POST, PUT, PATCH, DELETE. In a HAR file, static assets, analytics and other origins are counted in one "filtered: not an API call" entry. From text, a base URL, path or body field that is not in the text is dropped.
- **Auth.** Every credential is removed: Authorization, Cookie, any header whose name contains auth, token, key, secret or session, Postman auth blocks, curl `-u` and `-b`, credential query parameters, and `user:password@` in URLs. Those endpoints get `requiresAuth: true`, and the input gets `auth: { header, valueEnv: "CUSTOM_API_AUTH" }`. Enter the value in the auth field before running. Credential values never appear in the output, warnings or errors.
- Ids are slugs of the method and path (`get-products-id`). Path params (`:id`, `{{id}}`, `{id}`) become `{id}`. A path with a placeholder gets `setup` from the POST on its parent path; check its `idField`.
- **Setup for real API shapes.** When there is no POST on the parent path, the importer also finds: a user made by a register or sign-up endpoint (`/users/{userId}` from `POST /auth/register`, deleted afterwards with `DELETE /users/{userId}`; check `idField`, often `user.id`), a resource created under another one (`/reviews/{reviewId}` from `POST /products/{id}/reviews`), and a path id that is another resource's id (`/cart/items/{productId}`: the add-to-cart call gets setup that makes the product and `bodyFrom` for its id). Identifying body fields of a create (email, user name, ISBN, SKU, slug) are marked `unique`, never on login. Every choice is in the warnings.
- **Grouped by route.** Requests to the same route with different values in the path become one endpoint: `/products/42` and `/products/7` become `/products/{productId}`, `/asset/acme/badge` and `/asset/globex/badge` become `/asset/{asset}/badge` (only a middle segment, never the first or last word). The first recorded value goes to `pathParams` (for example `{ "productId": "42" }`) so the probe can call it without a setup step, and the warnings say what was grouped. Sheet cases can still use their own ids. Paths with no value segment stay separate. Code that calls `buildInput` can pass `groupRoutes: false` to keep every literal path.
- A missing or relative base URL leaves `baseUrl` empty, and Generate stays disabled until you fill it in.
- **Big imports.** Every imported endpoint is selected. Each costs about 2 model calls of the 60-call budget; above 50 endpoints the preview shows the estimate. A run that stops at the budget is continued from the terminal with `--resume` (see Run it).
- **Confluence page link.** With source `text`, a single Confluence page link (and nothing else in the box) is read through the Confluence REST API with the same settings, host check and token redaction as test case links, and the page's text is imported as if it had been pasted: each table row stays on one line, code blocks keep their JSON. A Jira or Zephyr Scale link is refused with a message; for those, paste the text. The first warning names the page that was read.
- Acceptance criteria in a ticket are not turned into tests yet.

### Test case sheets

Already have manual test cases in a spreadsheet? The agent automates exactly those: one test per row,
named `[TC-ID] [type] Title`, so every result maps back to the sheet.

In the UI: **Run options**, **Test cases**, then **Upload CSV or Excel** (or **Paste instead** and paste
rows copied from Excel or Google Sheets). The preview shows how the columns were read, the row count and
a warning per row (missing ID, unknown endpoint). **Template CSV** gives a starting sheet.
From the terminal:

```
npm run agent -- input/local-shop.json --test-cases input/local-shop-test-cases.csv --test-cases-mode sheet-only
```

or put it in the input file: `"testCases": { "file": "local-shop-test-cases.csv", "mode": "sheet-plus-agent" }`
(the path is relative to the input file; see `input/local-shop-sheet.json`).

- **Formats.** `.csv`, `.tsv`, `.txt` (comma, semicolon or tab), and `.xlsx` (the first sheet). Old `.xls`
  files are refused; save as `.xlsx` or `.csv`.
- **Columns** are matched by name, ignoring case and punctuation: **ID** (`Test Case ID`, `TC ID`, `Key`,
  `Issue key`, ...), **Title** (`Summary`, `Name`, `Scenario`, ...), **Steps / Request** (`Steps`,
  `Request`, `Description`, `Action`, ...), **Expected Result** (`Expected`, `Expected Outcome`, ...), and
  optional **Endpoint**, **Method**, **Priority**, **Preconditions**, **Test Data**, **Known issue**,
  **Required data** and **Automation** (see [Statuses, skips and known issues](#statuses-skips-and-known-issues)). Other columns are
  ignored and listed. Step-per-row exports (Xray, Zephyr) work: a row with no ID and no title continues the
  case above.
- **Endpoint matching.** The Endpoint column first (an endpoint id, `GET /products/{id}`, a path or a URL),
  then a `METHOD /path` line in the steps, then the model (one call per 25 unmatched cases, counted in the
  run budget). A case that matches nothing is reported as **not automated** with the reason, never dropped.
- **Modes.** **My test cases + agent suggestions** (UI: **My cases + suggestions**; default, `sheet-plus-agent`): your cases, plus the
  agent's own cases for what the sheet does not cover, titled `[agent] [type] ...`; suggestions that repeat
  a sheet case are dropped. **Only my test cases** (UI: **Only my cases**; `sheet-only`): exactly one test per row and nothing
  else. The agent adds no tests of its own (the summary shows `agentSuggestions: 0`), and only the
  endpoints your rows name are probed and tested. The UI says which mode is on under the toggle; from the
  terminal use `--test-cases-mode sheet-only` or `"mode": "sheet-only"` in the input.
- **The rules still apply.** Every test passes the static gate. A case whose steps or expected result are
  too vague, that expects a 5xx, or that contradicts what the API answered when probed (for example the
  sheet says 201 and the API returns 200) is not guessed at: it becomes a test marked **needs review**
  (`test.fixme` in Playwright, a pending test in Pactum) with the reason. It never runs and never passes,
  and it does not change the exit code.
- **Skipped, blocked, manual and known issues.** See [Statuses, skips and known issues](#statuses-skips-and-known-issues).
- **Expected results are read clause by clause.** "Response is 400 or 404 JSON error, not 500 or 502"
  expects 400 or 404 (the test asserts the status is one of them) and rules out 500 and 502; codes after
  *not*, *never*, *must not be*, *instead of* or *other than* are never read as expected. Each clause
  (split on lines, semicolons and sentences) must map to an assertion in the test. When a test passes but
  some clause has no assertion (for example "items are sorted by name"), the case is **partially
  covered**, never passed, and the reason lists the missing clauses. When the probe response contradicts
  a clause (the sheet says `download_url` contains `/cdn/`, the API returns `/files/...`), the case is
  **needs review** with expected and actual.
- **Which case types an endpoint gets.** happy and schema always; invalid-input when the endpoint has a
  request body, a path id, a 4xx response documented in its OpenAPI spec, `"allowInvalidInput": true`, or a
  sheet case that expects a 4xx (other than 401/403); auth when it requires auth; authz when there is
  another role. A case of a type the endpoint does not allow is **needs review** with that rule and how to
  turn the type on. See [Test rules](#test-rules) for images, paging and cross-call checks.
- **Traceability.** `out/traceability.csv` and `out/traceability.xlsx` list every row with ID, Title,
  Endpoint, Test file, Status (passed, partially covered, failed, needs review, not automated, skipped,
  manual, blocked, known issue, unexpected pass), Reason code, Coverage, Reason, Jira and Confluence, followed by the agent suggestions. Test file is blank when no runnable test
  automates the case (needs review, dropped by the static gate, not automated). Coverage is how many
  clauses of the case's expected result a test assertion checks (`2/3 (66.7%)`). Reasons are never
  shortened. Jira and Confluence come from sheet columns of that name (`Jira`, `Jira link`, `Story`,
  `Confluence`, `Confluence page`, ...; a `Jira key` column stays the case ID), or from the import: each
  Jira issue's browse link, the Confluence page a case was read from, the Zephyr Scale key. The summary and
  the UI show the overall **assertion coverage**: of all the clauses in the sheet's expected results, how
  many a test checks (cases without a test count as not checked). The UI shows the same table with download buttons, `out/summary.json` has `testCases`, the
  Allure report labels each test with its case ID (`caseId` and a tag), and the exported framework and zip
  include `traceability.csv`.
- **Limits.** 5 MB, 1000 test cases, 100 columns and 4000 characters per cell. Excel files are read for
  their stored values only: formulas are never run, links never followed.
- **Jira and Confluence links.** See the next section: paste a link instead of exporting a file.

#### Statuses, skips and known issues

A test that did not run, or that failed for a bug the team already knows about, is never shown as passed
and never hidden. Every such case has a status and a **reason code**:

| Status | Reason code | When |
|---|---|---|
| skipped | `MISSING_TEST_DATA` | The case uses a placeholder like `[OTHER_BRAND]` and the test data file has no value for it |
| manual | `MANUAL` / `MANUAL_VISUAL` | The **Automation** column says manual (`Manual`, `Manual - visual check`, ...). Visual checks get `MANUAL_VISUAL` |
| blocked | `DATA_NOT_ON_ENV` | The **Required data** is not on the environment: the test checked before it ran and skipped itself |
| blocked | `ENV_UNAVAILABLE` | The data lookup could not answer (no connection, 401, 403, 429 or a 5xx) |
| needs review | `SPEC_UNCLEAR` (or none) | Steps or expected result too vague, or they contradict the API |
| known issue | `KNOWN_ISSUE` | The **Known issue** column names a Jira bug and the test failed as expected |
| unexpected pass | `KNOWN_ISSUE` | The known issue's test passed: the bug may be fixed. This is a finding (needs review, exit 1) |

- **Known issue column** (`Known issue`, `Known bug`, `Bug`, `Defect`, ...): a Jira key and an optional note,
  for example `SHOP-8: delete does not check the token`. A cell without a Jira key is ignored with a
  warning and the case runs as a normal test. The agent then writes the test with the correct expected
  status (401 here) and marks it as expected to fail (`test.fail(...)` in Playwright, `knownIssue(...)` in
  Pactum). Known issues come only from this column: the model can never mark a test as a known issue.
- **Required data column** (`Required data`, `Required files`, ...): names separated by `;`, `,` or new
  lines (`Summer Hat (seasonal); Classic Tee`). Before the test runs it asks the environment, with the
  lookup endpoint from the test data file, and skips itself as **blocked** (`DATA_NOT_ON_ENV`) when a name
  is not in the answer. The lookup is always a GET.
- **Automation column**: a case marked manual is listed as **manual** and never generated.
- **Test data file**, one per environment (`input/local-shop-test-data.json`):

  ```json
  { "environment": "local", "values": { "CATEGORY": "tops" }, "lookup": { "endpointId": "list-products" } }
  ```

  `values` fill the `[PLACEHOLDER]` names (upper case, 3 or more characters) in the steps and expected
  results; `lookup` names a GET endpoint of the input (and an optional `query`) used for Required data.
  Give it with `--test-data input/staging-test-data.json` or `"testData": "staging-test-data.json"` in the
  input file. Keep no secrets in it. The exported framework includes it as `config/test-data.json`
  (point `TEST_DATA_FILE` at another file to run the same tests against another environment).
- **Where you see them.** The console lists each skipped test and known issue with its reason. The
  dashboard has **Skipped** and **Known issues** tiles next to Passed and Failed, and lists each one with
  its code and reason under the findings. `out/summary.json` has `totals.skipped`, `totals.knownIssues`,
  `totals.skippedByCode`, `skippedTests` and `knownIssues` (see `ui/CONTRACT.md`). Allure tags known
  issues `known issue` with a link to the Jira key.
- **The model cannot skip.** The static gate still rejects `test.skip`, `test.fixme`, `test.fail`,
  `this.skip()` and the markers above in model-written code. The agent adds the markers itself, after the
  gate, only from the sheet columns and the test data file.

Try it: `npm run agent -- input/local-shop-statuses.json` (seven cases, one of each status).

#### The sheet decides the expected status

The probe (one real call per endpoint before planning) only shows what a response looks like: its fields,
types and headers. The status a test expects comes from your sheet:

- **The sheet's status wins.** When a row says `201 Created` and the probe saw `200`, the test still
  expects 201. The run shows who is right: if the API answers 200 the test fails as **needs review**, and
  the console and dashboard list a **probe warning** before the run (`the sheet expects 201; the API
  answered 200 when probed`). A row with no status code uses the probe's 2xx.
- **A probe that does not work no longer blocks your cases.** When the probe of an endpoint fails (a 404
  because the id in the config does not exist, a 503 maintenance page), the endpoint is still planned from
  the sheet with the statuses it names, and the console prints `<endpoint> WARNING probe not usable (404):
  planning the team's cases from the sheet, with the statuses it names`. Without sheet cases the endpoint
  is skipped as before.
- **Cases with their own ids get their own probe.** A row whose steps name a literal path
  (`GET /products/1`, `GET /products/999999`) runs against exactly that path, and the agent sends one
  extra GET for it before planning (`case probes: ...` in the console, `out/probes/<id>.cases.json`). At
  most 20 per run (`--case-probes N`, 0 turns them off). Writes (POST, PUT, PATCH, DELETE) are never
  probed, and neither is a case whose path needs a setup step.
- **A 5xx only when you documented it.** A test never expects a 5xx unless the row says so: a
  `Documented 5xx` column (any value except `no`, `-`, `n/a`; write where it is documented, for example
  `ops runbook 3.1`) or the tag `@documented-5xx` anywhere in the row. Then the test expects exactly that
  code and, when it passes, shows as **accepted 5xx** (not a finding). The same 503 without the column is
  **needs review** with the reason.

Try it: `npm run agent -- input/local-shop-probes.json` (a wrong 201, an unusable probe, cases with their
own ids, a write that is not probed and a documented 503 from `GET /maintenance` on the local API).

#### Test cases straight from Jira, Confluence, Xray or Zephyr Scale

Instead of exporting a sheet, paste a link. The agent reads the cases live, read-only, with your own
Atlassian account, and everything above (column matching, preview, modes, needs review, traceability)
works the same way.

| You paste | What is read |
|---|---|
| A Jira issue link (`.../browse/QA-12`) | that issue |
| A Jira saved filter link (`.../issues/?filter=10001`) or a search link (`...?jql=...`) | every issue it finds |
| JQL, e.g. `project = QA AND issuetype = Test` (or `jql: ...`) | every issue it finds |
| A Confluence page link (`.../wiki/spaces/QA/pages/12345/...`) | the test case table(s) on the page |
| `zephyr: QA-T1, QA-T2`, `zephyr: project = QA`, or a Zephyr Scale test case link | Zephyr Scale test cases with their steps |

**Set up once (per person).** In the UI open **Run options**, **Test cases**, **Jira or Confluence link**,
then **Connect Jira and Confluence**: your site address (`https://your-team.atlassian.net`), your Atlassian
email, and an API token from <https://id.atlassian.com/manage-profile/security/api-tokens> (choose
**Create API token**, the plain one, not "with scopes": scoped tokens only work through Atlassian's API
gateway). **Check and
save** signs in once to check them, then writes them to `.env` on your machine; the token is never shown
again. Or put them in `.env` yourself:

```
ATLASSIAN_BASE_URL=https://your-team.atlassian.net
ATLASSIAN_EMAIL=you@company.com
ATLASSIAN_API_TOKEN=<token>
# optional: Xray Cloud test steps (Jira > Apps > Xray > API Keys)
XRAY_CLIENT_ID=
XRAY_CLIENT_SECRET=
# optional: Zephyr Scale Cloud (profile picture > Zephyr API keys)
ZEPHYR_API_TOKEN=
```

Data Center / Server: `ATLASSIAN_BASE_URL` is your Jira address (with its context path, e.g.
`https://jira.company.com/jira`), leave `ATLASSIAN_EMAIL` empty and put a personal access token in
`ATLASSIAN_API_TOKEN` (sent as a bearer token), and set `CONFLUENCE_BASE_URL` when Confluence has its own
address. `ATLASSIAN_DEPLOYMENT=cloud|datacenter` overrides the automatic choice (`*.atlassian.net` is Cloud).

From the terminal:

```
npm run agent -- input/local-shop.json --test-cases "https://your-team.atlassian.net/issues/?filter=10001"
npm run agent -- input/local-shop.json --test-cases "project = QA AND labels = api" --test-cases-mode sheet-only
```

or in the input file: `"testCases": { "link": "https://your-team.atlassian.net/browse/QA-12" }`.

How each source becomes rows:
- **Jira** (Cloud: `GET /rest/api/3/search/jql`, paged with `nextPageToken`; Data Center:
  `/rest/api/2/search`). Key becomes ID, Summary becomes Title, the description (rich text turned into plain
  text) becomes the steps, and a line or heading starting with "Expected result" splits off the expected
  result. Custom fields whose names match a column (Expected Result, Endpoint, Method, Test Data,
  Preconditions, Steps) are used automatically.
- **Xray.** For issues of type Test: Xray Cloud through its GraphQL API (`XRAY_CLIENT_ID` and
  `XRAY_CLIENT_SECRET`), Xray Data Center through its REST API with the Jira token. Steps, data and expected
  results are numbered; Gherkin and generic tests use their definition. Without Xray credentials on Cloud
  the description is used and the preview says so.
- **Zephyr Scale.** Cloud through `api.zephyrscale.smartbear.com/v2` with `ZEPHYR_API_TOKEN`; Data Center
  through `/rest/atm/1.0` with the Jira token. Name, objective, precondition and step-by-step scripts.
- **Confluence** (Cloud: `GET /wiki/api/v2/pages/{id}?body-format=storage`; Data Center:
  `/rest/api/content`). Every table on the page whose header row has a Title or Steps column is read; other
  tables are skipped and listed.

Safety and limits: only the configured Atlassian site (and the Xray and Zephyr Scale API hosts) is ever
called, so a link to any other host is refused before a request; redirects are not followed; HTTPS only
(plain http only for `localhost`); read-only requests; 1000 cases, 100 results per page, 10 MB per
response; HTTP 429 and 503 are retried up to 3 times after `Retry-After` (at most 60 s). 401, 403 and 404
come back as plain messages that say what to check. Tokens never appear in messages, logs, the summary,
the generated tests' environment or the export. The ticket and page text is treated as untrusted data in
every prompt, like a sheet.

Not included yet: Zephyr Squad (the older Zephyr for Jira), Confluence short links (`/x/...`, open the page
and copy the full link), pages behind SSO-only Data Center sites that reject tokens, and writing results
back to Xray or Zephyr test executions. Try it offline with `npm run mock:atlassian` (a fake Atlassian
site with sample cases; it prints the `.env` lines to use).

#### Robot Framework suites

Already have API tests in Robot Framework? Give the agent the suite, and it writes a Playwright (or Pactum) test for each Robot test:

```
npm run agent -- input/my-api.json --test-cases tests/api/              # a folder of .robot files
npm run agent -- input/my-api.json --test-cases tests/api/orders.robot  # one suite
```

Or set `"testCases": { "file": "suites/orders.robot", "mode": "sheet-only" }` in the input, or upload a `.robot` file in the UI's Test cases box. `sheet-only` converts just your tests; `sheet-plus-agent` adds the agent's own suggestions for what the suite misses. Try it on the sample: `npm run agent input/local-shop-robot.json` (12 Robot tests for the local shop). `test-fixtures/robot/` has a suite per feature (variable files, tags, templates, secrets, old keywords, RESTinstance, loops); run them with `npm run agent input/local-shop-robot-features.json`.

To see how your suites convert before any run (no model call, no request, nothing written): `npm run robot:preview -- tests/api/` (add `--full` for the steps, preconditions and test data). It reads the resource files too and lists every warning.

How it works: the agent reads the suite without running it, and each Robot test (each row of a templated test) becomes one test case, exactly like a sheet row. Then the usual pipeline runs: probe, plan, the static gate, the run, traceability. So you get the same safety guard, cleanup, redaction and statuses, and a Robot check that the Playwright test does not assert shows up as **partially covered**, never as passed.

| From the Robot test | Becomes |
|---|---|
| The test name | the title |
| A tag `id:QA-T12` | the case ID (else `<SUITE>-<nn>`, plus `-<row>` for a template row) |
| The request whose response the status check is about (`GET On Session`, `POST On Session`, `Get Request`, sessionless `GET`, RESTinstance `GET`) | the steps: method and path, query, headers (auth by name only), body |
| Requests before it (a product created first) | the preconditions, with which value feeds the `{id}` in the path |
| `expected_status=`, `Status Should Be`, `Should Be Equal As Strings  ${resp.status_code}  200`, `Request Should Be Successful` | the expected status |
| `Should Be Equal`, `Dictionary Should Contain Key`, `Should Contain`, `Length Should Be`, `Validate Json By Schema File`, ... on the response | one expected-result line each (each one is a clause the coverage column tracks) |
| A Jira key tag (`SHOP-21`) / `known-issue:SHOP-12` / `robot:skip` or `manual` / `documented-5xx` / `priority:High` | the Jira column / a known issue / manual / a documented 5xx / the priority |
| A variable with no value in the files (`${PRODUCT_SKU}`) | a `[PRODUCT_SKU]` placeholder, filled per environment from the test data file (`--test-data`); without a value the case is skipped `MISSING_TEST_DATA` |

- **What is read.** The `.robot` files, the `.resource` files they import (relative paths and `${CURDIR}`), and the YAML and Python variable files they import. A Python variable file is read as text and never run: plain values are taken (strings, numbers, lists, dicts, f-strings and `+` of values from the same file), `os.getenv("X", "default")` uses only the default (the agent never reads your environment), and anything else (a function call, `get_variables()`) is listed in a warning and becomes a `[NAME]` placeholder. No other file type is opened. User keywords are expanded with their arguments, defaults, `RETURN` and embedded arguments. An uploaded file in the UI is read alone, so its resource keywords stay as text (the run says so); use the terminal with the folder for full suites.
- **Secrets never leave the files.** Credential headers are named but never shown, variables named like a secret (`${API_TOKEN}`, `${PASSWORD}`) and `%{ENV}` values are never read or printed, credential fields in bodies become `<removed>`, and every literal credential value seen is scrubbed from the cases.
- **Nothing is dropped silently.** A keyword the agent does not know (from a library or a resource it cannot read) is kept as text for the model and listed as a warning. FOR loops and IF blocks are read once (first branch) with a warning on the case. A Robot test that sends several requests in a row is planned around the one its status check is about; the later ones stay in the steps and in the expected result, so a missing check shows as partially covered.
- **Not covered yet:** flows across several calls as one test (the `[flow]` type), Python variable files that compute their values in code, other HTTP libraries than RequestsLibrary and the basics of RESTinstance (`GET`/`POST`, `Integer response status`, `String response body ...`).

To import only the endpoints from a suite (no OpenAPI file), use the `robot` importer on the folder: `npm run -s import robot -- tests/api` reads every suite in it with the resource and variable files they import, so requests sent from resource keywords are found too. Piped text (`npm run -s import robot < tests/api/orders.robot`, or source **Robot Framework suite** in the UI's Import tab) reads only that one file. Check the `idField` of every setup step the import adds (a register call often answers `{ "user": { "id" } }`, so the id is at `user.id`).

### Point it at another API

Write an input file (or use the Build tab in the UI):

```json
{
  "name": "my-api",
  "baseUrl": "https://api.example.com",
  "defaultHeaders": { "Accept": "application/json", "Content-Type": "application/json" },
  "auth": { "header": "Authorization", "valueEnv": "MY_API_AUTH" },
  "endpoints": [
    { "id": "list-items", "method": "GET", "path": "/items", "requiresAuth": false },
    { "id": "create-item", "method": "POST", "path": "/items", "requiresAuth": true,
      "body": { "name": "Example", "price": 10 } },
    { "id": "delete-item", "method": "DELETE", "path": "/items/{id}", "requiresAuth": true,
      "setup": { "endpointId": "create-item", "idField": "id" } }
  ]
}
```

- `name` is optional (lowercase letters, numbers, dashes). It names the framework folder; the default is the input file name.
- `layout` is optional: `"clients"` writes a client class per resource and a data file with the sample bodies (see "Client layer" above). Missing or `"flat"` keeps paths and bodies inside each test.
- `auth` is optional. The file only names the environment variable; put the value in `.env`. Without `auth`, no endpoint may have `requiresAuth: true`.
- `body` is the sample request body used for the happy path.
- `setup` means: before calling this endpoint, call `endpointId` with its sample body, read `idField` from the response, and put it into the path placeholder (`{id}`). `idField` may be a dot path when the id is nested (`"user.id"` for `{ "user": { "id": 7 }, "token": "..." }`). The setup endpoint runs its own setup first, so `/reviews/{reviewId}` can get its review from `POST /products/{id}/reviews`, which makes the product. Add `"cleanup": { "endpointId": "<a DELETE>" }` when the DELETE for what the step made is not the create path plus an id (a user made by `POST /auth/register` is deleted with `DELETE /users/{userId}`).
- `bodyFrom` (optional): body fields filled from what setup made, `{ "productId": "productId" }` for an add-to-cart call whose body needs a real product id. The keys are body fields (dot paths), the values name a setup step's `param`. An endpoint with no path placeholder can have setup for this; name the step's `param`: `"setup": { "endpointId": "create-product", "idField": "id", "param": "productId" }`. A path id that is another resource's id works the same way: `PATCH /cart/items/{productId}` gets `"setup": { "endpointId": "add-cart-item", "idField": "productId" }`, and add-cart-item makes the product and sends its id.
- `unique` (optional): body fields made new on every request built from the sample body, so a second create is not refused as a duplicate: `["email"]` turns `qa@example.com` into `qa+k3x9a@example.com`, a string of digits (an ISBN) keeps its length, other text gets `-k3x9a`. Tests get the same body from `ctx.body(p)`.
- See `input/local-shop-setup.json` for all of these against the local shop.
- `baseUrl` may have a path (`https://api.example.com/media/v1`). Endpoint paths are joined to it, so `/photos` calls `https://api.example.com/media/v1/photos`, in the probe, the generated tests and the exported framework, on every OS.
- `query` is the sample query string (`{ "page": 1, "per_page": 10 }`).
- `errorStatuses` (optional, 400-499): the 4xx codes the API documents for this endpoint. The OpenAPI importer fills it in. It turns on invalid-input tests.
- `allowInvalidInput: true` (optional): invalid-input tests for an endpoint with nothing else to make invalid, such as a query-only GET (bad page or filter values). Same as `--allow-invalid-input <ids>` or **Run options > Extra tests > Invalid-input tests** in the UI.
- `pathParams` (optional): fixed values for path placeholders no `setup` step fills, for example `"pathParams": { "id": "42" }` for `/products/{id}`. The importers write it for grouped routes. A setup value wins over it.
- `stableData: true` (optional): the endpoint's data does not change during the run, so tests may compare several calls (paging, totals). Same as `--stable-data <ids>` or **Extra tests > Stable data** in the UI. Read-only GET endpoints get this automatically when nothing in the run writes the same resource.

Then run `npm run agent path/to/my-api.json`.

### What you get

<p align="center">
  <img src=".github/assets/ui-results.png" alt="Local shop API results: 22 tests across five endpoints, 20 passed and two suspected API bugs, with findings and per-endpoint results" width="1100" />
  <br/><sub>The same local shop API run: the price-as-text request returns 500, and DELETE without auth returns 204. Both are reported as suspected API bugs.</sub>
</p>

<p align="center">
  <img src=".github/assets/ui-framework.png" alt="A suspected API bug with its expected and received status, the standalone Playwright framework tree, and the Download framework button" width="1100" />
  <br/><sub>Review the finding, inspect the standalone Playwright framework, and download it as a zip.</sub>
</p>

`frameworks/<name>/` is a standalone Playwright project (also downloadable as a zip from the UI):

```
<name>/
  package.json            npm test, npm run report (pinned Playwright, dotenv, TypeScript)
  playwright.config.ts    tests/, 1 worker, list + html reporters, loads .env
  config/api.json         base URL, headers and endpoints (no auth values)
  src/http.ts             API clients and createResource
  tests/fixtures/ctx.ts   the ctx fixture, the only file that reads process.env
  tests/<endpoint>.spec.ts
  .env.example            the auth variable to fill in
  README.md               coverage table, how to run, findings from the generating run
```

It never imports from this repo. Copy it anywhere, `npm install`, fill in `.env`, `npm test`.

#### Client layer (optional)

API tests have no pages, so a Page Object Model does not apply. The matching idea for an API is a client layer, and the agent can write one. Add `"layout": "clients"` to the input file (Playwright only for now):

```
<name>/
  src/clients/base.ts        the base class (sends through the ctx request context it is given)
  src/clients/products.ts    ProductsClient: one method per endpoint (listProducts, updateProduct, ...)
  src/data/products.ts       the sample request bodies (createProductBody(), updateProductBody())
  tests/update-product.spec.ts
```

A test then reads:

```ts
const response = await new ProductsClient(ctx.api).updateProduct(id, updateProductBody());
```

A path, a default query value or a sample body lives in one place, so an API change is one edit and not one per test. The client and data files are written by code from the input file, not by the model, and the class is given `ctx.api`, `ctx.noAuthApi` or `ctx.as('<role>')`, so the safety guard, the evidence and the cleanup work exactly as in the default layout. Try it: `npm run agent input/local-shop-clients.json`. The default layout (paths and bodies inside each test) is unchanged when `layout` is missing.

The measured eval score in "Results so far" was taken with the default layout. The client layer has passed the offline checks; its live eval (`npm run eval -- --layout clients`) has not been run yet.

**Font.** The UI and the HTML reports from an agent run (the Playwright report in `reports/html` and the
Allure report) use Calibri: `Calibri, Carlito, 'Segoe UI', Arial, sans-serif`. Calibri is not licensed for
the web, so no font file is bundled; on machines without it, Carlito (the free font with Calibri's exact
widths, `fonts-crosextra-carlito` on Linux) keeps the layout the same, then Segoe UI or Arial.

---

## Configuration

Everything is set in `.env` (start from `cp .env.example .env`; it holds only public demo values). The UI's setup cards write the model and the Jira and Confluence lines for you on your own machine.

| `.env` | What it sets |
|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL` | the model provider and model (see [Model providers](#model-providers)) |
| `MAX_CLAUDE_CALLS` | model calls allowed per run (default 60, about 2 per endpoint; `--budget N` overrides it for one run) |
| `MODEL_RETRIES` | retries with backoff when a model call gets HTTP 429 or a 5xx (default 3, 0 turns them off) |
| the auth variables your input file names | auth values for the API under test, for example `API_AUTH_VALUE`, `LOCAL_API_AUTH_VALUE` |
| `ATLASSIAN_*`, `CONFLUENCE_BASE_URL`, `XRAY_*`, `ZEPHYR_API_TOKEN` | optional: test cases and endpoints from Jira, Confluence, Xray or Zephyr Scale links |
| `HOSTED`, `HOST`, `UI_PORT`, `UI_USERS`, `HOSTED_*` | optional: hosted mode for a shared server, see [docs/HOSTING.md](docs/HOSTING.md) |

### Model providers

| `.env` | Effect |
|---|---|
| nothing set, Claude Code logged in | the agent calls the `claude` CLI with your login (no API cost beyond your plan) |
| `ANTHROPIC_API_KEY=sk-ant-...` | Claude through the Messages API, billed to that key; `LLM_MODEL` picks the model (default `claude-sonnet-5-5`) |
| `LLM_PROVIDER=openai` and `OPENAI_API_KEY=sk-...` | OpenAI through Chat Completions; `LLM_MODEL` picks the model (default `gpt-6.1-sol`) |

Which one wins when several are set: `LLM_PROVIDER=openai` always selects OpenAI (and requires `OPENAI_API_KEY`). Otherwise an `ANTHROPIC_API_KEY` beats the Claude Code login, and the login is used only when no key is set. The agent prints `model: <provider> <model> (API key|Claude Code login)` at the start of every run, so the choice is never silent.

Cost: a run on a 5-endpoint API makes about 10 model calls (two per endpoint, plus one retry each when the static gate rejects a spec), roughly 70 thousand input and 10 thousand output tokens. With a Claude or OpenAI key that is a few cents per run; with the Claude Code login it counts against your plan. `MAX_CLAUDE_CALLS` caps the calls per run.

The UI's setup card writes these lines for you. The prompts were tuned against Claude; use `npm run eval -- --provider openai` to see the detection table for OpenAI before standardising on it.

### Use Claude Code instead of an API key

You can run the agent with your Claude Code login. No API key is needed.

You need a paid Claude plan (Pro, Max, Ultra, Team or Enterprise) or a Claude Console account. The free Claude plan does not include Claude Code. Each person uses their own login; do not share an account. Usage counts against that person's plan.

1. Install the official Claude Code CLI (Node 22 or newer; do not use `sudo`):

```
npm install -g @anthropic-ai/claude-code@latest
```

2. Check the install:

```
claude --version
```

Expected: a version number followed by `(Claude Code)`, for example `2.1.211 (Claude Code)`. If you see `command not found` or `'claude' is not recognized`, close the terminal completely, open a new one, and try again. On Windows, add npm's global folder to your PATH (usually `%AppData%\npm`) and open a new terminal. See [Anthropic's setup guide](https://code.claude.com/docs/en/setup) if it still fails (that page also has a native installer).

3. Sign in once:

```
claude
```

On first use, Claude Code opens a browser window. Sign in with your Claude account. If the browser does not open, press `c` to copy the login URL and paste it into a browser. If the browser shows a login code instead of returning to the terminal, paste that code at the prompt. When the terminal says `Login successful`, press Enter, then type `/exit` to leave. (Later, `/login` inside a Claude Code session signs you in or switches accounts.)

4. In this repo's `.env`, make sure `ANTHROPIC_API_KEY` has no value. A key in `.env` wins over the login, and `LLM_PROVIDER=openai` always uses OpenAI instead.

5. From the repo folder, run `npm ci` (if you have not already) and `npm run ui`, then open http://localhost:3000. The key card should not appear, and the header should say `Claude via Claude Code login`. If you started the UI before installing or signing in, stop it (Ctrl+C) and start it again: the CLI is checked once at startup.

To switch back to an API key, click **Change** next to the model name at the top of the page, paste the key, and save. The header should then say `via API key`.

A shared or hosted server cannot use a personal Claude Code login; it needs an API key. See [docs/HOSTING.md](docs/HOSTING.md).

---

## Results so far

All numbers below come from runs on a developer Mac with Claude (`claude-sonnet-5-5`), framework Playwright, between 9 and 13 November 2026. They are single runs, not averages; the eval harness (`npm run eval`) is the tool for repeated runs with detection, false alarm and flakiness rates per provider.

These are single runs from 9 to 13 Nov 2026, made before later changes to planning, generation and the static gate (the changelog's Unreleased section). The measured eval score is in the next block.

**Eval score** (`npm run eval`, 23 Nov 2026, commit `bad4087`, Claude `claude-sonnet-5-5` by API key, Playwright, input `input/local-shop-login.json`):

| | Result |
|---|---|
| Runs | 24 of 24 valid (8 bug sets, 3 runs each): every run completed and tested all 5 endpoints |
| Detection | 36 of 36: each of the 6 detectable planted bugs was found in every run where it was on (3 runs alone, 3 runs with all bugs on) |
| False alarms | 0 of 42 suspected findings; with every bug off, 3 runs gave 0 findings |
| Flaky | no: the three runs of every bug set reported the same findings |
| Tests | 608 generated over the 24 runs (24 to 27 per run), 566 passed, 42 failed, and each of the 42 failures is a planted bug |
| Cost | 10 to 11 model calls per run (241 in total), 22 to 28 seconds per run |

How to read it, before quoting it:
- The catalog has 8 planted bugs. 6 can be detected today and were. 2 (`update-not-persisted`, `list-wrong-type`) need test types the agent does not have yet; they are reported as not-yet and are not part of the 36.
- This is the project's own benchmark: one small API (5 endpoints), the same local shop the prompts were developed against. It is a baseline that a later change must not lower, not a measurement on an API the agent has never seen.
- Three runs per bug set, one model, one framework. Pactum and the OpenAI provider have not been measured.

**Local shop API** (`input/local-shop.json`, two planted bugs, `npm run api:local`, 13 Nov 2026):
- Bugs on: 5 endpoints, 25 tests, 23 passed, 2 failed. Exactly the 2 planted bugs found (price sent as text returns 500; DELETE without a token returns 204). Every other test passes. 10 model calls, 79 seconds.
- Bugs off (`npm run api:local:fixed`, 9 Nov 2026): 0 findings, 0 failures.
- Login and roles (`input/local-shop-login.json` with the planted bug `viewer-can-delete` on, 13 Nov 2026): 5 endpoints, 27 tests, 3 findings: the two above plus `[authz]` viewer can delete (expected 403 or 404, got 204). 59 values redacted before the model, 15 records created and 15 deleted.
- Pactum on the same API (9 Nov 2026): 27 tests, the same 2 findings.
- The exported framework, run on its own outside this repo, gives the same results.

**Restful Booker** (`input/demo-small.json`, public API): 3 real bugs found in POST /booking, confirmed with direct requests:
- missing `firstname` returns 500 (expected 4xx)
- `totalprice` sent as text returns 200 and saves the booking with `totalprice: null`
- missing `bookingdates` returns 500 (expected 4xx)

---

## Platform notes

- **Node 22 or newer** on macOS, Windows or Linux. CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the typecheck, every offline suite, the Pactum template tests, a full `FAKE_MODEL=1` end-to-end run and `npm test` in both exported projects on `ubuntu-latest`, `windows-latest` and `macos-latest` with Node 22 and 24.
- **Windows:** npm scripts work the same in PowerShell and Git Bash (`cross-env` sets variables; CI runs both). CI also runs the UI and the whole agent from a folder with spaces in its path and on a drive letter other than `C:`. Set a variable for one command in PowerShell with `$env:NAME="value"; npm run ...`. If `claude` is not found after installing Claude Code, add npm's global folder (usually `%AppData%\npm`) to your PATH and open a new terminal.
- **macOS and Linux:** nothing extra. Install Claude Code without `sudo`.
- **Browsers:** not needed to generate or run tests. Only `npm run test:ui-layout` and `npm run test:ui-page` need Chromium (`npx playwright install chromium` once).
- **Shared servers** cannot use a personal Claude Code login; use an API key and hosted mode ([docs/HOSTING.md](docs/HOSTING.md)).

---

## Other commands

| Command | What it does |
|---|---|
| `npm run probe [input]` | Probe only, writes `out/probes/` |
| `npm run test:generated` | Rerun the generated tests (`INPUT_FILE=<input>` picks the API) |
| `npm run api:local:fixed` | Local shop API with the bugs fixed |
| `npx tsx agent/try-one.ts <input> <endpointId>` | Plan and generate one endpoint |
| `npm run -s import <type> < file` | Import endpoints from Postman, OpenAPI, cURL, HAR or text (see Importers) |
| `npm run test:robot` | Robot Framework suites as test cases and as an endpoint import, offline: the file format, keywords, checks, tags, secrets, resource files, folders, and the sample suite |
| `npm run test:importers` | Importer tests against `test-fixtures/importers/`, offline; the 2 live text-importer tests run only with `RUN_LIVE_CLAUDE_TESTS=1` and a model |
| `npm run test:platform` | The parts that differ between macOS, Windows and Linux (how tools are started, paths) |
| `npm run test:ui-layout` | Opens the UI in headless Chromium at 1920 to 390 px wide and at 125% and 150% zoom, with a long input name, base URL, `.env` variable and path, and checks the two columns never overlap, nothing sticks out of its card and the page never scrolls sideways (needs `npx playwright install chromium` once) |
| `npm run test:ui-page` | Clicks through the UI in headless Chromium the way a tester does, offline with no model call, and checks the fixes from the team's test sheet (needs `npx playwright install chromium` once, or `CHROME_PATH` pointing to a Chrome) |
| `npm run test:ui-smoke` | Starts the UI with `npm run ui` and calls the routes that load the agent modules (input validation, key check); CI runs it on Windows from a folder with spaces on a J: drive |
| `npm run test:e2e` | Whole agent with `FAKE_MODEL=1` (no key) for both frameworks against the local API, then `npm install` and `npm test` in each exported project |

---

## Documentation

| Doc | For |
|---|---|
| [docs/TEAM-SETUP.md](docs/TEAM-SETUP.md) | first-time setup, step by step with the expected output |
| [docs/DEMO.md](docs/DEMO.md) | showing the agent to someone |
| [docs/HOSTING.md](docs/HOSTING.md) | running it on a shared server |
| [docs/ROADMAP.md](docs/ROADMAP.md) | plan and open items |
| [KIT.md](KIT.md) | the demo test kit: the bundled demo APIs and input files |
| [CHANGELOG.md](CHANGELOG.md) | release notes |

---

## Contributing

Found a bug or have an idea? Open an issue. We review pull requests case by case. Before opening a pull request, run `npm run typecheck` and the offline suites CI runs (for example `npm run test:gate`, `npm run test:safety`, `npm run test:e2e`). The rules for changing the code are in [`CLAUDE.md`](CLAUDE.md).

---

## License

MIT. Copyright 2026 SprintSynergy (https://sprintsynergy.com). See [LICENSE](LICENSE).

---

<p align="center">
  <strong>Built by <a href="https://sprintsynergy.com">SprintSynergy</a></strong><br/>
  <sub>SprintSynergy is an AI-based QA automation company: AI testing agents plus our QA team.</sub>
</p>

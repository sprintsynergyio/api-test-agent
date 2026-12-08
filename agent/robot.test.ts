import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseExpectedStatus } from './expected';
import { importRobot, importRobotPath } from './importers/robot';
import { sheetStatusDecision } from './plan';
import { parseSuiteText, robotRequests, robotSheet, splitRow, loadRobotCases, _internal } from './robot';
import { readPythonVariables } from './robot-pyvars';
import { loadSheetFile, matchExplicit, parseSheet, prepareSheetCases, SheetError, type ParsedSheet, type SheetCase } from './test-cases';

// npm run test:robot: Robot Framework suites as a test case source (agent/robot.ts) and as an endpoint
// import (agent/importers/robot.ts), offline. The file format, variables, user keywords, the
// RequestsLibrary and RESTinstance keywords, checks, templates, tags, secrets, imported files, folders,
// the sheet dispatch, and the sample suite input/local-shop-robot/.

let failed = 0;
let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(
      () => {
        passed++;
        console.log(`ok    ${name}`);
      },
      (err) => {
        failed++;
        console.log(`FAIL  ${name}\n      ${String((err as Error)?.stack ?? err).split('\n').slice(0, 6).join('\n      ')}`);
      },
    );
}

const SETTINGS = `*** Settings ***
Library    RequestsLibrary
Library    Collections
Suite Setup    Create Session    api    https://shop.example.test    headers=\${HEADERS}

*** Variables ***
&{HEADERS}    Authorization=Bearer abcdef1234567890    X-Brand=fl
`;

function sheetOf(body: string, more = ''): ParsedSheet {
  return robotSheet([{ file: 'suite.robot', text: `${SETTINGS}${more}\n*** Test Cases ***\n${body}` }]);
}
function caseOf(body: string, more = ''): SheetCase {
  return sheetOf(body, more).cases[0];
}
function allText(s: ParsedSheet): string {
  return JSON.stringify(s);
}
const lines = (...l: string[]) => l.join('\n');

async function main() {
  // ---------- the file format ----------
  await check('cells: two spaces, a tab, the pipe format and comments', () => {
    assert.deepEqual(splitRow('    GET On Session    api  /x'), ['', 'GET On Session', 'api', '/x']);
    assert.deepEqual(splitRow('Name\tLog\t\tx'), ['Name', 'Log', 'x']);
    assert.deepEqual(splitRow('Log    a b    # a comment'), ['Log', 'a b']);
    assert.deepEqual(splitRow('| My test | Log | x |'), ['My test', 'Log', 'x']);
    assert.deepEqual(splitRow('   '), []);
  });
  await check('sections in any spelling, ... continuations, a step on the name row', () => {
    const s = parseSuiteText(lines('*Settings*', 'Library    RequestsLibrary', '* Test Case *', 'First    Log    x', '    ${r}=    GET On Session    api', '    ...    /items    expected_status=200', '*** Keywords ***', 'Do It', '    No Operation'), 'a.robot');
    assert.equal(s.tests.length, 1);
    assert.deepEqual(s.tests[0].steps.map((x) => x.cells), [['Log', 'x'], ['${r}=', 'GET On Session', 'api', '/items', 'expected_status=200']]);
    assert.equal(s.keywords[0].name, 'Do It');
  });
  await check('named arguments and status names', () => {
    assert.deepEqual(_internal.splitNamed('json=${body}'), ['json', '${body}']);
    assert.equal(_internal.splitNamed('a\\=b'), null);
    assert.deepEqual(_internal.statusList('Not Found'), [404]);
    assert.deepEqual(_internal.statusList('200, 201'), [200, 201]);
    assert.equal(_internal.statusList('anything'), 'any');
    assert.deepEqual(_internal.parseExtended("resp.json()['data'][0]"), { base: 'resp', path: [{ call: 'json' }, { key: 'data' }, { key: 0 }] });
  });

  // ---------- requests ----------
  await check('GET On Session with params, status check, case fields', () => {
    const c = caseOf(lines('List shoes', '    [Tags]    id:QA-T1    QA-77    priority:High', '    &{q}=    Create Dictionary    category=shoes    limit=${10}', '    ${resp}=    GET On Session    api    /products    params=${q}', '    Status Should Be    200    ${resp}'));
    assert.equal(c.id, 'QA-T1');
    assert.equal(c.method, 'GET');
    assert.match(c.steps, /^GET \/products\n/);
    assert.match(c.steps, /Query: category=shoes&limit=10/);
    assert.match(c.steps, /X-Brand: fl; the auth credentials of the session are sent/);
    assert.equal(c.expected, 'Status 200');
    assert.equal(c.jira, 'QA-77');
    assert.equal(c.priority, 'High');
    assert.match(c.steps, /Source: Robot Framework test "List shoes" \(suite\.robot, line \d+\)/);
  });
  await check('POST with a JSON body: Robot types kept (strings unless ${n}), body in test data', () => {
    const c = caseOf(lines('Create', '    ${b}=    Create Dictionary    name=Mug    price=${12.5}    stock=3    active=${True}    note=${None}', '    ${resp}=    POST On Session    api    /products    json=${b}    expected_status=201'));
    assert.equal(c.testData, '{"name":"Mug","price":12.5,"stock":"3","active":true,"note":null}');
    assert.match(c.steps, /JSON body: \{"name":"Mug"/);
    assert.equal(c.expected, 'Status 201');
  });
  await check('old keywords, sessionless keywords, library prefix and a JSON string body', () => {
    const a = caseOf(lines('Old', '    ${resp}=    Post Request    api    /orders    data={"sku": "A1", "qty": 2}', '    Should Be Equal As Strings    ${resp.status_code}    201'));
    assert.match(a.steps, /^POST \/orders/);
    assert.match(a.steps, /Body \(data=, sent as given\): \{"sku":"A1","qty":2\}/);
    assert.equal(a.expected, 'Status 201');
    const b = caseOf(lines('Sessionless', '    ${resp}=    RequestsLibrary.GET    https://other.example.test/health?deep=1    expected_status=Not Found'));
    assert.match(b.steps, /^GET \/health\?deep=1/);
    assert.equal(b.expected, 'Status 404');
  });
  await check('the default of the On Session keywords is success, phrased so no 5xx is read from it', () => {
    const c = caseOf(lines('Default', '    ${resp}=    GET On Session    api    /products'));
    assert.match(c.expected, /^Status 2xx/);
    assert.deepEqual(parseExpectedStatus(c.expected).expectsRanges, ['2xx']);
    assert.deepEqual(sheetStatusDecision(c.expected, { status: 200, usable: true }), { status: '200' });
    const any = caseOf(lines('Any', '    ${resp}=    GET On Session    api    /products    expected_status=any'));
    assert.equal(any.expected, '');
  });
  await check('status checks: Status Should Be by name, Should Be True, Request Should Be Successful, a check on the status wins', () => {
    assert.equal(caseOf(lines('A', '    ${r}=    POST On Session    api    /p    json={}    expected_status=any', '    Status Should Be    Created    ${r}')).expected, 'Status 201');
    assert.equal(caseOf(lines('B', '    ${r}=    GET On Session    api    /p    expected_status=anything', '    Should Be True    ${r.status_code} == 404')).expected, 'Status 404');
    assert.equal(caseOf(lines('C', '    ${r}=    GET On Session    api    /p', '    Request Should Be Successful    ${r}')).expected, 'Status 2xx (any success status)');
    assert.equal(caseOf(lines('D', '    ${r}=    GET On Session    api    /p    expected_status=200', '    Should Be Equal As Integers    ${r.status_code}    202')).expected, 'Status 202');
  });
  await check('body checks become one expected-result line each', () => {
    const c = caseOf(lines('Checks', '    ${r}=    GET On Session    api    /products/7', '    ${json}=    Set Variable    ${r.json()}', '    Should Be Equal    ${json[\'name\']}    Mug', '    Should Be Equal As Numbers    ${r.json()}[price]    199', '    Dictionary Should Contain Key    ${json}    id', '    Should Contain    ${r.text}    Mug', '    Length Should Be    ${json[\'tags\']}    2', '    Should Be Equal    ${r.headers[\'Content-Type\']}    application/json', '    Validate Json By Schema File    ${json}    schemas/product.json'));
    assert.deepEqual(c.expected.split('\n'), ['Status 2xx (any success status)', 'body.name is "Mug"', 'body.price is 199', 'the response body has the field "id"', 'the response body text contains "Mug"', 'body.tags has length 2', 'the Content-Type header is "application/json"', 'the response body matches the JSON schema schemas/product.json']);
    // body.price is 199 is a value, never a status: the status stays the probe's 2xx.
    assert.deepEqual(sheetStatusDecision(c.expected, { status: 200, usable: true }), { status: '200' });
  });

  // ---------- keywords ----------
  await check('user keywords: arguments, defaults, named arguments, RETURN and [Return], BDD and embedded names', () => {
    const more = lines('*** Keywords ***', 'Create Product', '    [Arguments]    ${name}    ${price}=${1}    ${category}=misc', '    ${b}=    Create Dictionary    name=${name}    price=${price}    category=${category}', '    ${r}=    POST On Session    api    /products    json=${b}    expected_status=201', '    RETURN    ${r.json()[\'data\'][\'productId\']}', 'Get Product "${id}"', '    ${r}=    GET On Session    api    /products/${id}', '    [Return]    ${r}');
    const c = caseOf(lines('Flow', '    ${id}=    Create Product    Mug    category=kitchen', '    ${r}=    When Get Product "${id}"', '    Status Should Be    200    ${r}'), more);
    assert.match(c.steps, /^GET \/products\/\{productId\}\n/);
    assert.match(c.preconditions, /First the Robot test sends POST \/products; .*JSON body: \{"name":"Mug","price":1,"category":"kitchen"\} \(\{productId\} comes from its body\.data\.productId\)/);
    assert.equal(c.expected, 'Status 200');
  });
  await check('the main request is the one the status check is about; later requests stay in the steps with a warning', () => {
    const s = sheetOf(lines('Two calls', '    [Tags]    id:T2', '    ${a}=    POST On Session    api    /carts    json={}    expected_status=201', '    ${b}=    GET On Session    api    /carts/${a.json()[\'id\']}', '    Status Should Be    200    ${b}', '    ${c}=    DELETE On Session    api    /carts/${a.json()[\'id\']}    expected_status=204'));
    const c = s.cases[0];
    assert.match(c.steps, /^GET \/carts\/\{id\}/);
    assert.match(c.steps, /After that, the Robot test also sends:\n- DELETE \/carts\/\{id\}/);
    assert.match(c.expected, /^Status 200\nOn the DELETE \/carts\/\{id\} response: Status 204/);
    assert.ok(s.warnings.some((w) => w.caseId === 'T2' && /sends 2 requests in a row/.test(w.message)));
  });
  await check('loops and IF blocks: body read once with a warning; unknown keywords kept as text', () => {
    const s = sheetOf(lines('Loop', '    [Tags]    id:L1', '    FOR    ${sku}    IN    A1    B2', '        ${r}=    GET On Session    api    /items/${sku}', '    END', '    IF    $flag', '        Log    yes', '    ELSE', '        Fail    no', '    END', '    Check Inventory Report    ${r}'));
    const c = s.cases[0];
    assert.match(c.steps, /^GET \/items\/\{value\}/);
    assert.match(c.steps, /- FOR \$\{sku\}  IN  A1  B2 \(loop\)/);
    assert.match(c.steps, /- Check Inventory Report  <the GET response>|- Check Inventory Report/);
    const w = s.warnings.filter((x) => x.caseId === 'L1').map((x) => x.message).join('\n');
    assert.match(w, /FOR loop/);
    assert.match(w, /IF block/);
    assert.match(w, /keyword "Check Inventory Report" is not a RequestsLibrary or BuiltIn keyword/);
  });

  // ---------- templates and tags ----------
  await check('templates: one case per data row, embedded arguments, Test Template, IDs with the row', () => {
    const more = lines('*** Keywords ***', 'Price ${price} is rejected', '    ${b}=    Create Dictionary    price=${price}', '    ${r}=    POST On Session    api    /products    json=${b}    expected_status=400', 'Lookup Is Missing', '    [Arguments]    ${id}', '    ${r}=    GET On Session    api    /products/${id}    expected_status=404');
    const s = sheetOf(lines('Bad prices', '    [Template]    Price ${price} is rejected', '    abc', '    -1', 'Missing ids', '    [Tags]    id:MI', '    [Template]    Lookup Is Missing', '    999', '    0'), more);
    assert.deepEqual(s.cases.map((c) => c.id), ['SUITE-01-1', 'SUITE-01-2', 'MI-1', 'MI-2']);
    assert.equal(s.cases[1].title, 'Bad prices (-1)');
    assert.equal(s.cases[1].testData, '{"price":"-1"}');
    assert.equal(s.cases[2].expected, 'Status 404');
    assert.match(s.cases[3].steps, /^GET \/products\/0/);
    const t = robotSheet([{ file: 'x.robot', text: lines(SETTINGS, '*** Settings ***', 'Test Template    Lookup Is Missing', more, '*** Test Cases ***', 'Row one    5', 'Row two    6') }]);
    assert.deepEqual(t.cases.map((c) => c.steps.split('\n')[0]), ['GET /products/5', 'GET /products/6']);
  });
  await check('tags: known issue, manual (robot:skip), documented 5xx, Test Tags and Default Tags, -tag', () => {
    const more = lines('*** Settings ***', 'Test Tags    api', 'Default Tags    smoke');
    const s = sheetOf(lines('Known', '    [Tags]    known-issue:SHOP-12 crashes on text price', '    ${r}=    POST On Session    api    /p    json={}    expected_status=400', 'Skipped', '    [Tags]    robot:skip', '    ${r}=    GET On Session    api    /p', 'Maintenance', '    [Tags]    documented-5xx    -api', '    ${r}=    GET On Session    api    /maintenance    expected_status=503', 'Bad known', '    [Tags]    known-issue:later', '    ${r}=    GET On Session    api    /p'), more);
    const [known, skipped, maint, bad] = s.cases;
    assert.equal(known.knownIssue, 'SHOP-12 crashes on text price');
    assert.equal(skipped.automation, 'Manual: the Robot test is tagged robot:skip');
    assert.equal(maint.documented5xx, 'Robot tag documented-5xx');
    assert.equal(bad.knownIssue, undefined);
    assert.ok(s.warnings.some((w) => w.caseId === bad.id && /without a Jira key/.test(w.message)));
    const prepared = prepareSheetCases([skipped], null).cases[0];
    assert.equal(prepared.declaredSkip?.code, 'MANUAL');
  });

  // ---------- secrets ----------
  await check('secrets: header values, secret variables, %{ENV}, credential body fields and login keyword arguments never reach a case', () => {
    process.env.ROBOT_TEST_SECRET_TOKEN = 'env-secret-value-9876';
    const more = lines('*** Variables ***', '${API_KEY}    key-literal-55555', '${PASSWORD}    hunter22pass', '*** Keywords ***', 'Login As', '    [Arguments]    ${user}    ${pw}', '    No Operation');
    const s = sheetOf(lines('Secrets', '    Create Session    s2    https://x.test    headers={"X-Api-Key": "literal-key-777777"}', '    Login As    admin    S3cretPassword!',
      '    Log In With Token    admin    S3cretPassword!', '    ${b}=    Create Dictionary    user=admin    password=${PASSWORD}    pin=plain-pin-4444    token=${API_KEY}', '    ${r}=    POST On Session    s2    /login    json=${b}    headers={"Authorization": "Bearer %{ROBOT_TEST_SECRET_TOKEN}"}', '    Should Be Equal    ${r.json()[\'key\']}    ${API_KEY}'), more);
    const text = allText(s);
    for (const secret of ['abcdef1234567890', 'key-literal-55555', 'hunter22pass', 'literal-key-777777', 'S3cretPassword!', 'env-secret-value-9876']) assert.ok(!text.includes(secret), `${secret} leaked`);
    assert.match(s.cases[0].testData, /"password":"<removed>"/);
    assert.match(s.cases[0].testData, /"token":"<removed>"/);
    assert.match(s.cases[0].testData, /"user":"admin"/);
    assert.match(s.cases[0].steps, /- Log In With Token  <removed>  <removed>/);
    delete process.env.ROBOT_TEST_SECRET_TOKEN;
  });
  await check('variables with no value become [NAME] placeholders that the test data file fills', () => {
    const s = sheetOf(lines('Sku', '    ${r}=    GET On Session    api    /products/sku/${PRODUCT_SKU}    expected_status=200', '    Should Be Equal    ${r.json()[\'brand\']}    %{BRAND=fabletics}'));
    const c = s.cases[0];
    assert.match(c.steps, /^GET \/products\/sku\/\[PRODUCT_SKU\]/);
    const endpoints = [{ id: 'get-by-sku', method: 'GET', path: '/products/sku/{sku}' }];
    assert.equal(matchExplicit(prepareSheetCases([c], { values: {} } as never).cases[0], endpoints).endpointId, null);
    const filled = prepareSheetCases([c], { values: { PRODUCT_SKU: 'FL-1001' } } as never).cases[0];
    assert.equal(filled.declaredSkip, undefined);
    const m = matchExplicit(filled, endpoints);
    assert.equal(m.endpointId, 'get-by-sku');
    assert.deepEqual(m.pathValues, { sku: 'FL-1001' });
    assert.match(c.expected, /body\.brand is "fabletics"/);
    assert.equal(prepareSheetCases([c], { values: {} } as never).cases[0].declaredSkip?.code, 'MISSING_TEST_DATA');
  });

  // ---------- files and folders ----------
  const dir = mkdtempSync(join(tmpdir(), 'ata-robot-'));
  try {
    mkdirSync(join(dir, 'suites', 'nested'), { recursive: true });
    mkdirSync(join(dir, 'resources'));
    writeFileSync(join(dir, '.env'), 'LEAK_ME=top-secret-env-file-value\n');
    writeFileSync(join(dir, 'resources', 'common.resource'), lines('*** Settings ***', 'Variables    ../vars/qa.yaml', '*** Keywords ***', 'Open Api', '    Create Session    api    ${BASE_URL}    headers={"Authorization": "Bearer rsrc-token-31337"}'));
    mkdirSync(join(dir, 'vars'));
    writeFileSync(join(dir, 'vars', 'qa.yaml'), 'BASE_URL: https://qa.example.test\nPRODUCT_ID: 42\nCLIENT_SECRET: yaml-secret-1234567\n');
    writeFileSync(join(dir, 'suites', 'products.robot'), lines('*** Settings ***', 'Resource    ${CURDIR}/../resources/common.resource', 'Resource    ../.env', 'Variables    ../vars/env.py', 'Suite Setup    Open Api', '*** Test Cases ***', 'Get one', '    [Tags]    id:DUP', '    ${r}=    GET On Session    api    /products/${PRODUCT_ID}    params=secret=${CLIENT_SECRET}', '    Status Should Be    200    ${r}'));
    writeFileSync(join(dir, 'suites', 'nested', 'orders.robot'), lines('*** Settings ***', 'Resource    ../../resources/common.resource', 'Suite Setup    Open Api', '*** Test Cases ***', 'List orders', '    [Tags]    id:DUP', '    ${r}=    GET On Session    api    /orders', 'No requests', '    Log    nothing here'));
    writeFileSync(join(dir, 'notes.txt'), 'not a suite');
    await check('a folder: every .robot file, resources by relative path and ${CURDIR}, YAML variables, no other files', () => {
      const s = loadRobotCases(join(dir, 'suites'));
      // Files in name order, nested folders included: nested/orders.robot before products.robot.
      assert.deepEqual(s.cases.map((c) => `${c.id} ${c.title}`), ['DUP List orders', 'ORDERS-02 No requests', 'DUP-2 Get one']);
      const get = s.cases.find((c) => c.title === 'Get one')!;
      // A Resource named ../.env is refused by its type; the file's value never shows up (checked below).
      assert.match(get.steps, /^GET \/products\/42\nQuery: secret=<removed>/);
      assert.match(get.steps, /the auth credentials of the session are sent/);
      const text = allText(s);
      for (const secret of ['rsrc-token-31337', 'yaml-secret-1234567', 'top-secret-env-file-value']) assert.ok(!text.includes(secret), `${secret} leaked`);
      const w = s.warnings.map((x) => x.message).join('\n');
      assert.match(w, /Variables \.\.\/vars\/env\.py not read \(file not found\); its values become \[NAME\] placeholders/);
      assert.match(w, /duplicate ID "DUP"/);
      assert.match(w, /no HTTP request found/);
    });
    await check('the sheet loader takes a .robot file or a folder; an upload reads only that file', async () => {
      const a = await loadSheetFile(join(dir, 'suites'));
      assert.equal(a.format, 'robot');
      const b = await loadSheetFile(join(dir, 'suites', 'products.robot'));
      assert.equal(b.cases.length, 1);
      const up = await parseSheet(readFileSync(join(dir, 'suites', 'products.robot')), 'products.robot');
      assert.equal(up.format, 'robot');
      assert.match(up.cases[0].steps, /session "api" was created where the converter cannot see it|auth unknown/);
      assert.ok(up.warnings.some((w) => /Resource .* not read \(only the uploaded file is read; run the agent with --test-cases <folder>/.test(w.message)));
      await assert.rejects(loadSheetFile(join(dir, 'notes.txt')), SheetError);
      await assert.rejects(loadSheetFile(join(dir, '.env')), SheetError);
      await assert.rejects(parseSheet('*** Settings ***\nLibrary    RequestsLibrary\n', 'empty.robot'), /Robot Framework suite: no Robot tests found/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // ---------- RESTinstance ----------
  await check('RESTinstance basics: the library URL, Set Headers, Integer response status, body checks', () => {
    const s = robotSheet([{ file: 'rest.robot', text: lines('*** Settings ***', 'Library    REST    https://api.example.test', '*** Test Cases ***', 'Rest', '    Set Headers    {"Authorization": "Bearer rest-token-424242"}', '    GET    /products/1', '    Integer    response status    200', '    String    response body name    Mug') }]);
    const c = s.cases[0];
    assert.match(c.steps, /^GET \/products\/1\nHeaders: the auth credentials of the session are sent/);
    assert.equal(c.expected, 'Status 200\nbody.name is a string equal to "Mug"');
    assert.ok(!allText(s).includes('rest-token-424242'));
  });

  // ---------- the status parser ----------
  await check('expected results: a number compared with a response field is a value, not a status', () => {
    assert.deepEqual(parseExpectedStatus('Status 200\nbody.code is 500').expects, [200]);
    assert.deepEqual(parseExpectedStatus('body.total is "250" and status 201').expects, [201]);
    assert.deepEqual(parseExpectedStatus('response.items has length 404').expects, []);
    assert.deepEqual(parseExpectedStatus('response.status is 201').expects, [201]);
    assert.deepEqual(parseExpectedStatus('body.status_code is 404').expects, [404]);
    assert.deepEqual(parseExpectedStatus('Response is 400 or 404 JSON error, not 500 or 502'), { expects: [400, 404], forbids: [500, 502], expectsRanges: [], forbidsRanges: [] });
  });

  // ---------- the endpoint importer ----------
  await check('import: one endpoint per route, a successful sample body, auth from credentials or a 401 test, no secret', () => {
    const text = readFileSync('input/local-shop-robot/resources/shop.resource', 'utf8') + '\n' + readFileSync('input/local-shop-robot/products.robot', 'utf8');
    const r = importRobot(text);
    assert.equal(r.input.baseUrl, 'http://localhost:4000');
    const eps = Object.fromEntries(r.input.endpoints.map((e) => [`${e.method} ${e.path}`, e]));
    assert.deepEqual(Object.keys(eps).sort(), ['DELETE /products/{id}', 'GET /products', 'GET /products/{id}', 'POST /products', 'POST /products/import', 'PUT /products/{id}'].filter((k) => k !== 'POST /products/import'));
    assert.deepEqual(eps['POST /products'].body, { name: 'Trail Runner Shoe', price: 89.99, category: 'shoes', inStock: true });
    assert.equal(eps['DELETE /products/{id}'].requiresAuth, true);
    assert.equal(eps['GET /products/{id}'].setup && 'endpointId' in eps['GET /products/{id}'].setup ? eps['GET /products/{id}'].setup.endpointId : null, 'post-products');
    assert.deepEqual(r.input.auth, { header: 'Authorization', valueEnv: 'CUSTOM_API_AUTH' });
    assert.ok(r.skipped.some((x) => /POST \S*\/products\/import/.test(x.item)));
    assert.ok(!JSON.stringify(r).includes('local-shop-demo-token'));
  });
  await check('import from a path: resource keywords and variable files are read, one endpoint per route whatever the placeholder name, no secret', () => {
    // Piped text is that one file: the requests inside resource keywords are not expanded.
    const piped = importRobot(readFileSync('test-fixtures/robot/suites/01_products.robot', 'utf8'));
    assert.ok(piped.input.endpoints.some((e) => e.path === '/products/{value}'));
    const r = importRobotPath('test-fixtures/robot/suites');
    assert.equal(r.input.baseUrl, 'http://localhost:4000');
    const keys = r.input.endpoints.map((e) => `${e.method} ${e.path}`).sort();
    assert.deepEqual(keys, ['DELETE /products/{id}', 'GET /maintenance', 'GET /products', 'GET /products/{id}', 'GET /users/{id}', 'POST /auth/register', 'POST /products', 'PUT /products/{id}']);
    const byKey = Object.fromEntries(r.input.endpoints.map((e) => [`${e.method} ${e.path}`, e]));
    assert.equal(byKey['GET /users/{id}'].setup && 'endpointId' in byKey['GET /users/{id}'].setup ? byKey['GET /users/{id}'].setup.endpointId : null, 'post-auth-register');
    assert.ok(r.warnings.some((w) => /qa\.py: 1 value\(s\) are not plain values .*TODAY/.test(w)));
    assert.ok(r.warnings.some((w) => /notes\.txt not read/.test(w)));
    assert.equal(r.warnings.filter((w) => /get_variables/.test(w)).length, 1, 'a warning from a shared file is listed once');
    const json = JSON.stringify(r);
    for (const secret of ['Sup3rSecretPw!', 'literal-api-key-123456', 'rest-literal-token-998877', 'Robot-Pass-2026!', 'yaml-only-secret-value-4242']) assert.ok(!json.includes(secret), secret);
    // The same through the CLI, and a path for another type is refused.
    const tsx = join('node_modules', 'tsx', 'dist', 'cli.mjs');
    const cli = spawnSync(process.execPath, [tsx, 'agent/import.ts', 'robot', 'input/local-shop-robot'], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).input.endpoints.map((e: { method: string; path: string }) => `${e.method} ${e.path}`).sort(), ['DELETE /products/{id}', 'GET /products', 'GET /products/{id}', 'POST /products', 'PUT /products/{id}']);
    const other = spawnSync(process.execPath, [tsx, 'agent/import.ts', 'openapi', 'x.yaml'], { encoding: 'utf8' });
    assert.equal(other.status, 1);
    assert.match(other.stderr, /a path argument is read only by the robot importer/);
    const missing = spawnSync(process.execPath, [tsx, 'agent/import.ts', 'robot', 'nope'], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /import FAILED cannot read nope/);
  });
  await check('import: a suite with no base URL value and no requests', () => {
    const r = importRobot(lines('*** Test Cases ***', 'One', '    Create Session    api    ${BASE_URL}', '    ${x}=    GET On Session    api    /health'));
    assert.equal(r.input.baseUrl, '');
    assert.ok(r.warnings.some((w) => /base URL comes from a Robot variable/.test(w)));
    assert.throws(() => importRobot(lines('*** Test Cases ***', 'One', '    Log    hi')), /No requests found/);
    assert.throws(() => importRobot('just text'), /is this a Robot Framework \.robot file/);
    const reqs = robotRequests(lines('*** Test Cases ***', 'One', '    ${x}=    GET    https://h.test/a?b=1'));
    assert.equal(reqs.requests[0].url, 'https://h.test/a?b=1');
  });

  // ---------- Python variable files (agent/robot-pyvars.ts) ----------
  await check('Python variable files: plain values, f-strings, + and names read earlier; nothing is run', () => {
    const r = readPythonVariables(lines(
      'import os',
      'ENV = "qa"',
      "BASE = f'https://api.{ENV}.example.test'",
      'PREFIX = "/api/" + "v2"',
      'N = 3 + 4',
      'NEG = -1.5',
      'FLAGS = (True, False, None)',
      'BRANDS = [',
      '    "alpha",  # first',
      "    'beta',",
      ']',
      'HEADERS = {"X-Brand": "alpha", 2: "two"}',
      'RAW = r"C:\\tmp\\${x}"',
      'LONG = """one',
      'two"""',
      'JOINED = "a" "b"',
      'TYPED: str = "yes"',
      '_HIDDEN = 1',
      'CALL = make_value()',
      'EXPR = ENV.upper()',
      'UNKNOWN = OTHER',
      'MIXED = "a" + 1',
      'FSTR = f"{ENV!r}"',
      'def get_variables():',
      '    INSIDE = 1',
      '    return {}',
    ));
    // Strings come back as Robot cells: \ and ${ are escaped so robot.ts reads them literally.
    assert.deepEqual(r.values, { ENV: 'qa', BASE: 'https://api.qa.example.test', PREFIX: '/api/v2', N: 7, NEG: -1.5, FLAGS: [true, false, null], BRANDS: ['alpha', 'beta'], HEADERS: { 'X-Brand': 'alpha', '2': 'two' }, RAW: 'C:\\\\tmp\\\\\\${x}', LONG: 'one\ntwo', JOINED: 'ab', TYPED: 'yes' });
    assert.deepEqual([...r.notRead].sort(), ['CALL', 'EXPR', 'FSTR', 'MIXED', 'UNKNOWN']);
    assert.equal(r.hasGetVariables, true);
  });
  await check('Python variable files: os.getenv and os.environ become %{NAME}, never read', () => {
    process.env.ROBOT_PY_SECRET = 'must-never-be-read-1234';
    const r = readPythonVariables(lines('import os', 'A = os.getenv("SHOP_URL", "http://localhost:4000")', "B = os.environ.get('ROBOT_PY_SECRET')", 'C = os.environ["SHOP_ENV"]', 'D = os.getenv("X", None)', 'E = os.path.join("a", "b")'));
    assert.deepEqual(r.values, { A: '%{SHOP_URL=http://localhost:4000}', B: '%{ROBOT_PY_SECRET}', C: '%{SHOP_ENV}', D: '%{X}' });
    assert.deepEqual(r.notRead, ['E']);
    assert.ok(!JSON.stringify(r).includes('must-never-be-read-1234'));
    delete process.env.ROBOT_PY_SECRET;
  });
  await check('Python variable files in a suite: values used, literal path kept, secrets removed, values not read become placeholders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ata-robot-py-'));
    try {
      writeFileSync(join(dir, 'env.py'), lines('import os', 'BASE_URL = os.getenv("SHOP_URL", "http://localhost:4000")', 'API_TOKEN = "py-literal-token-5555"', 'SKU = "FL-" + "1001"', 'RAW_PATH = r"/files/${x}"', 'STAMP = time.time()'));
      writeFileSync(join(dir, 's.robot'), lines('*** Settings ***', 'Library    RequestsLibrary', 'Variables    env.py', '*** Test Cases ***', 'By sku', '    ${r}=    GET    ${BASE_URL}/products/${SKU}?t=${STAMP}    headers={"Authorization": "Bearer ${API_TOKEN}"}', '    Status Should Be    200    ${r}', 'Raw path', '    ${r}=    GET    ${BASE_URL}${RAW_PATH}    expected_status=200'));
      const s = loadRobotCases(join(dir, 's.robot'));
      assert.match(s.cases[0].steps, /^GET \/products\/FL-1001\?t=\[STAMP\]\nHeaders: the auth credentials of the session are sent/);
      // ${x} inside a Python string is text, not a Robot variable.
      assert.match(s.cases[1].steps, /^GET \/files\/\$\{x\}/);
      assert.ok(!allText(s).includes('py-literal-token-5555'));
      assert.ok(s.warnings.some((w) => /env\.py: 1 value\(s\) are not plain values and were not read \(the file is never run\): STAMP/.test(w.message)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // ---------- the feature suites (test-fixtures/robot/) ----------
  await check('the feature suites test-fixtures/robot/suites: IDs, conversions and warnings', () => {
    process.env.LOCAL_API_AUTH_VALUE = 'Bearer local-shop-demo-token';
    const s = loadRobotCases('test-fixtures/robot/suites');
    assert.deepEqual(s.cases.map((c) => c.id), ['FX-001', 'FX-002', 'FX-003', 'FX-004', 'FX-005', 'FX-006', 'FX-007', 'FX-020-1', 'FX-020-2', 'FX-021', 'FX-022', 'FX-023', 'TAGS-AND-TEMPLATES-05', 'TAGS-AND-TEMPLATES-06', 'FX-030', 'FX-031', 'FX-032', 'FX-033', 'FX-040', 'FX-041', 'FX-042', 'FX-043', 'FX-044', 'FX-045', 'FX-050']);
    const by = Object.fromEntries(s.cases.map((c) => [c.id, c]));
    const first = (id: string) => by[id].steps.split('\n')[0];
    assert.equal(first('FX-003'), 'GET /products/{id}');
    assert.match(by['FX-003'].preconditions, /\{id\} comes from its body\.id/);
    assert.equal(by['FX-004'].expected, 'Status 2xx (any success status)\nbody.price is 30');
    assert.equal(first('FX-005'), 'GET /products/999999');
    assert.equal(by['FX-007'].expected, 'Status 401');
    assert.match(by['FX-007'].steps, /Headers: X-Brand: alpha; sent without auth credentials/);
    assert.equal(by['FX-020-2'].testData, '{"name":"Bad Price","price":"-5","category":"kitchen","inStock":true}');
    assert.equal(by['FX-021'].knownIssue, 'SHOP-77');
    assert.equal(by['FX-022'].automation, 'Manual: the Robot test is tagged manual');
    assert.equal(by['FX-023'].documented5xx, 'Robot tag documented-5xx');
    assert.equal(by['FX-030'].expected, 'Status 200\nbody.email is "robot.user@example.com"');
    assert.match(by['FX-030'].preconditions, /POST \/auth\/register; Headers: X-Brand: alpha; JSON body: \{"email":"robot\.user@example\.com","password":"<removed>","name":"QA User"\} \(\{id\} comes from its body\.user\.id\)/);
    assert.equal(first('FX-031'), 'GET /products/[PRODUCT_ID]');
    assert.match(by['FX-033'].steps, /- Log In As Admin  <removed>  <removed>/);
    assert.equal(first('FX-041'), 'GET /products/1');
    assert.doesNotMatch(by['FX-041'].steps, /auth/);
    assert.match(by['FX-042'].expected, /On the DELETE \/products\/\{id\} response: Status 204\nOn the GET \/products\/\{id\} response: Status 404/);
    assert.equal(by['FX-044'].method, '');
    assert.equal(by['FX-050'].expected, 'Status 200\nbody.name is a string');
    const text = allText(s);
    for (const secret of ['local-shop-demo-token', 'literal-api-key-123456', 'Sup3rSecretPw!', 'rest-literal-token-998877', 'yaml-only-secret-value-4242', 'Robot-Pass-2026!', 'not a Robot resource file']) assert.ok(!text.includes(secret), `${secret} leaked`);
    const w = s.warnings.map((x) => x.message);
    assert.equal(w.filter((m) => /qa\.py: 1 value\(s\) are not plain values/.test(m)).length, 1, 'a shared resource warns once');
    assert.ok(w.some((m) => /Resource \.\.\/notes\.txt not read \(only \.robot, \.resource, \.yaml, \.yml, \.py files are read\)/.test(m)));
    assert.equal(s.warnings.length, 11);
  });

  // ---------- the sample suite ----------
  await check('the sample suite input/local-shop-robot: 12 cases with their IDs and expected results', () => {
    const s = loadRobotCases('input/local-shop-robot');
    assert.deepEqual(s.cases.map((c) => c.id), ['RF-001', 'RF-002', 'RF-003', 'RF-004', 'RF-005', 'RF-006', 'RF-007', 'RF-008', 'PRODUCTS-09-1', 'PRODUCTS-09-2', 'RF-010', 'RF-011']);
    const by = Object.fromEntries(s.cases.map((c) => [c.id, c]));
    assert.equal(by['RF-004'].expected, 'Status 401');
    assert.match(by['RF-004'].steps, /Headers: sent without auth credentials/);
    assert.match(by['RF-005'].preconditions, /\{id\} comes from its body\.id/);
    assert.equal(by['RF-007'].expected, 'Status 2xx (any success status)\nbody.price is 15');
    assert.equal(by['RF-008'].expected, 'Status 401');
    assert.equal(by['RF-010'].automation, 'Manual: the Robot test is tagged robot:skip');
    assert.equal(s.warnings.length, 0, s.warnings.map((w) => w.message).join('\n'));
    // %{LOCAL_API_AUTH_VALUE} is never read from this process's environment.
    process.env.LOCAL_API_AUTH_VALUE = 'Bearer local-shop-demo-token';
    assert.ok(!allText(loadRobotCases('input/local-shop-robot')).includes('local-shop-demo-token'));
  });

  await check('npm run robot:preview prints the cases and warnings without any request', () => {
    const r = spawnSync(process.execPath, [join('node_modules', 'tsx', 'dist', 'cli.mjs'), 'agent/robot-preview.ts', 'input/local-shop-robot', '--full'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^12 test case\(s\) from input\/local-shop-robot: 1 manual, 0 without a recognised request, 0 warning\(s\)/);
    assert.match(r.stdout, /RF-005  View one product\n  request:  GET \/products\/\{id\}/);
    assert.match(r.stdout, /preconditions:\n    First the Robot test sends POST \/products/);
    const bad = spawnSync(process.execPath, [join('node_modules', 'tsx', 'dist', 'cli.mjs'), 'agent/robot-preview.ts', 'nope.robot'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /robot preview FAILED cannot read nope\.robot/);
  });

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

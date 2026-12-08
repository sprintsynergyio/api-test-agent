# Robot Framework feature suites

Suites written the way teams write API tests in Robot Framework with RequestsLibrary, one file per feature
of the converter (`agent/robot.ts`). They use the local shop API (`npm run api:local`) and fake secret
values only.

| File | What it shows |
|---|---|
| `suites/01_products.robot` | the RequestsLibrary keywords and checks: `GET/POST/PUT/DELETE On Session`, `expected_status=`, `Status Should Be` by name, `Should Be True`, `Request Should Be Successful`, a product created first by a resource keyword |
| `suites/02_tags_and_templates.robot` | `id:`, Jira key, `known-issue:KEY`, `manual`, `documented-5xx`, `priority:`, a `[Template]` with embedded arguments, default IDs, a known-issue tag without a Jira key |
| `suites/03_variables_and_secrets.robot` | values from `env/qa.py` and `env/qa.yaml`, a register call whose `user.id` feeds the next request, `${PRODUCT_ID}` filled from `test-data.json`, a literal API key, a login keyword whose arguments are hidden |
| `suites/04_old_style_and_blocks.robot` | `Get Request`, a sessionless full URL, several calls in one test, FOR and IF, `Wait Until Keyword Succeeds`, a keyword from `notes.txt`, which is refused by its type |
| `suites/05_restinstance.robot` | the RESTinstance basics |
| `resources/shop_api.resource` | sessions and keywords with arguments, defaults, `RETURN`, `[Return]` and an embedded argument |
| `env/qa.py` | a Python variable file: plain values, an f-string, `os.getenv` with and without a default, a value computed in code and `get_variables()` (both listed as not read) |
| `env/qa.yaml` | a YAML variable file with a dict and a secret |

See the conversion without any model call or request:

```
npm run robot:preview -- test-fixtures/robot/suites --full
```

Run them through the agent (Tab 1 `npm run api:local`):

```
npm run agent input/local-shop-robot-features.json
```

`npm run test:robot` pins what each case converts to; `npm run test:e2e` runs them with the fake model.

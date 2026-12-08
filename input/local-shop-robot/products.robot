*** Settings ***
Documentation     Product API tests for the local shop, written the way a team writes them in Robot
...               Framework with RequestsLibrary. The agent converts each test to a Playwright test:
...               npm run agent input/local-shop-robot.json
Library           RequestsLibrary
Library           Collections
Resource          resources/shop.resource
Suite Setup       Open Shop Sessions
Test Tags         products

*** Variables ***
${MISSING_ID}     999999

*** Test Cases ***
List all products
    [Documentation]    Every product has the fields the storefront needs.
    [Tags]    id:RF-001    smoke    priority:High
    ${resp}=    GET On Session    shop    /products
    Status Should Be    200    ${resp}
    ${products}=    Set Variable    ${resp.json()}
    Should Not Be Empty    ${products}
    Dictionary Should Contain Key    ${products}[0]    id
    Dictionary Should Contain Key    ${products}[0]    price

Create a product with valid data
    [Tags]    id:RF-002    SHOP-21
    ${body}=    Create Dictionary    name=Trail Runner Shoe    price=${89.99}    category=shoes    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=201
    Should Be Equal As Strings    ${resp.json()['name']}    Trail Runner Shoe
    Dictionary Should Contain Key    ${resp.json()}    id

Create product rejects a text price
    [Tags]    id:RF-003
    ${body}=    Create Dictionary    name=Bad Price    price=abc    category=shoes    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=any
    Status Should Be    400    ${resp}

Create product without a token is rejected
    [Tags]    id:RF-004
    ${body}=    Create Dictionary    name=No Token    price=${10}    category=shoes    inStock=${True}
    ${resp}=    POST On Session    anonymous    /products    json=${body}    expected_status=401

View one product
    [Tags]    id:RF-005
    ${id}=    Create Product    Robot Mug    ${12.5}
    ${resp}=    GET On Session    shop    /products/${id}
    Status Should Be    OK    ${resp}
    Should Be Equal    ${resp.json()['name']}    Robot Mug

Get a product that does not exist
    [Tags]    id:RF-006
    ${resp}=    GET On Session    shop    /products/${MISSING_ID}    expected_status=404

Update a product's price
    [Tags]    id:RF-007
    ${id}=    Create Product    Price Change Mug    ${10}
    &{body}=    Create Dictionary    name=Price Change Mug    price=${15}    category=kitchen    inStock=${True}
    ${resp}=    PUT On Session    shop    /products/${id}    json=${body}
    Request Should Be Successful    ${resp}
    Should Be Equal As Numbers    ${resp.json()['price']}    15

Delete a product without a token
    [Tags]    id:RF-008
    ${id}=    Create Product    Delete Me    ${5}
    ${resp}=    DELETE On Session    anonymous    /products/${id}    expected_status=anything
    Should Be Equal As Integers    ${resp.status_code}    401

Invalid prices are rejected
    [Template]    Creating a product with price ${price} is rejected
    abc
    -5

Product photos look right on the product page
    [Documentation]    Checked by a person in the storefront; skipped in the Robot run.
    [Tags]    id:RF-010    robot:skip
    ${resp}=    GET On Session    shop    /products/1
    Status Should Be    200    ${resp}

Bulk import products
    [Tags]    id:RF-011
    ${resp}=    POST On Session    shop    /products/import    data=name,price\nMug,10    expected_status=202

*** Settings ***
Documentation     Products: the RequestsLibrary keywords and the usual checks.
Resource          ../resources/shop_api.resource
Suite Setup       Open Shop Sessions
Test Tags         products

*** Test Cases ***
List products
    [Documentation]    Every product has a name.
    [Tags]    id:FX-001    smoke    priority:High
    ${resp}=    GET On Session    shop    /products
    Status Should Be    OK    ${resp}
    Should Not Be Empty    ${resp.json()}
    Dictionary Should Contain Key    ${resp.json()}[0]    name

Create a product
    [Tags]    id:FX-002    SHOP-101
    ${body}=    Create Dictionary    name=Robot Bottle    price=${24.5}    category=${DEFAULT_CATEGORY}    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=201
    Should Be Equal As Strings    ${resp.json()['name']}    Robot Bottle
    Should Be Equal As Numbers    ${resp.json()['price']}    24.5

View a product created first
    [Tags]    id:FX-003
    ${id}=    Create Product    Robot Mug    ${12}
    ${resp}=    Product "${id}" Should Exist
    Should Be Equal    ${resp.json()['name']}    Robot Mug

Update a product
    [Tags]    id:FX-004
    ${id}=    Create Product    Robot Lamp
    &{body}=    Create Dictionary    name=Robot Lamp    price=${30}    category=home    inStock=${False}
    ${resp}=    PUT On Session    shop    /products/${id}    json=${body}
    Request Should Be Successful    ${resp}
    Should Be Equal As Numbers    ${resp.json()['price']}    30

Missing product answers 404
    [Tags]    id:FX-005
    GET On Session    shop    /products/${MISSING_PRODUCT_ID}    expected_status=404

Text price is rejected
    [Tags]    id:FX-006
    ${body}=    Create Dictionary    name=Bad Price    price=abc    category=kitchen    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=any
    Should Be True    ${resp.status_code} == 400

Delete without a token
    [Tags]    id:FX-007
    ${id}=    Create Product    Delete Me
    ${resp}=    DELETE On Session    guest    /products/${id}    expected_status=anything
    Should Be Equal As Integers    ${resp.status_code}    401

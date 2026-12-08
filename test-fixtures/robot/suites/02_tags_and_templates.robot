*** Settings ***
Documentation     Tags that map to case fields, templates, and default IDs.
Resource          ../resources/shop_api.resource
Suite Setup       Open Shop Sessions

*** Test Cases ***
Invalid prices are rejected
    [Tags]    id:FX-020
    [Template]    Creating a product priced ${price} is rejected
    abc
    -5

Known bug on a text price
    [Tags]    id:FX-021    known-issue:SHOP-77
    ${body}=    Create Dictionary    name=Known Bug    price=abc    category=kitchen    inStock=${True}
    POST On Session    shop    /products    json=${body}    expected_status=400

Checked by hand
    [Documentation]    A person checks the product photos in the storefront.
    [Tags]    id:FX-022    manual
    ${resp}=    GET On Session    shop    /products/1
    Status Should Be    200    ${resp}

Documented maintenance answer
    [Tags]    id:FX-023    documented-5xx
    GET On Session    shop    /maintenance    expected_status=503

No ID tag gets a default ID
    ${resp}=    GET On Session    shop    /products
    Should Not Be Empty    ${resp.json()}

Known issue tag without a Jira key
    [Tags]    known-issue:later
    GET On Session    shop    /products

*** Keywords ***
Creating a product priced ${price} is rejected
    ${body}=    Create Dictionary    name=Bad Price    price=${price}    category=kitchen    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=any
    Status Should Be    Bad Request    ${resp}

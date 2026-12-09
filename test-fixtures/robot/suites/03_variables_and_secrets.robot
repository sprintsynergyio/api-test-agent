*** Settings ***
Documentation     Variables from the Python and YAML files, placeholders, and secrets that must never show.
Resource          ../resources/shop_api.resource
Suite Setup       Open Shop Sessions

*** Variables ***
${API_KEY}        literal-api-key-123456

*** Test Cases ***
Register a user and read it back
    [Tags]    id:FX-030
    ${id}=    Register A New User
    ${resp}=    GET On Session    shop    /users/${id}
    Status Should Be    200    ${resp}
    Should Be Equal    ${resp.json()['email']}    ${NEW_USER_EMAIL}

Product id comes from test data
    [Tags]    id:FX-031
    ${resp}=    GET On Session    shop    /products/${PRODUCT_ID}
    Status Should Be    200    ${resp}

Header with a literal key
    [Tags]    id:FX-032
    ${resp}=    GET On Session    shop    /products    headers={"X-Api-Key": "${API_KEY}", "X-Trace": "robot"}
    Status Should Be    200    ${resp}

Login keyword arguments are hidden
    [Tags]    id:FX-033
    Log In As Admin    admin    Sup3rSecretPw!
    ${resp}=    GET On Session    shop    /products

*** Settings ***
Documentation     Sessions and shared keywords for the Robot feature suites (local shop API).
Library           RequestsLibrary
Library           Collections
Variables         ../env/qa.py
Variables         ../env/qa.yaml

*** Keywords ***
Open Shop Sessions
    ${headers}=    Create Dictionary    Authorization=${AUTH_TOKEN}    X-Brand=${BRAND}    User-Agent=${USER_AGENT}
    Create Session    shop    ${BASE_URL}    headers=${headers}
    Create Session    guest    ${BASE_URL}    headers=&{GUEST_HEADERS}

Create Product
    [Arguments]    ${name}    ${price}=${10}    ${category}=${DEFAULT_CATEGORY}
    ${body}=    Create Dictionary    name=${name}    price=${price}    category=${category}    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=201
    RETURN    ${resp.json()['id']}

Product "${id}" Should Exist
    ${resp}=    GET On Session    shop    /products/${id}
    Status Should Be    200    ${resp}
    [Return]    ${resp}

Register A New User
    ${body}=    Create Dictionary    email=${NEW_USER_EMAIL}    password=${NEW_USER_PASSWORD}    name=QA User
    ${resp}=    POST On Session    guest    /auth/register    json=${body}    expected_status=201
    RETURN    ${resp.json()['user']['id']}

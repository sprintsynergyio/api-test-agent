*** Settings ***
Documentation     Sessions and shared keywords for the local shop suites.
Library           RequestsLibrary
Library           Collections

*** Variables ***
${BASE_URL}       http://localhost:4000
${AUTH_TOKEN}     %{LOCAL_API_AUTH_VALUE}

*** Keywords ***
Open Shop Sessions
    ${headers}=    Create Dictionary    Authorization=${AUTH_TOKEN}    Content-Type=application/json
    Create Session    shop    ${BASE_URL}    headers=${headers}
    Create Session    anonymous    ${BASE_URL}

Create Product
    [Arguments]    ${name}    ${price}
    ${body}=    Create Dictionary    name=${name}    price=${price}    category=kitchen    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=201
    RETURN    ${resp.json()['id']}

Creating a product with price ${price} is rejected
    ${body}=    Create Dictionary    name=Bad Price    price=${price}    category=shoes    inStock=${True}
    ${resp}=    POST On Session    shop    /products    json=${body}    expected_status=any
    Should Be True    ${resp.status_code} == 400

*** Settings ***
Documentation     Old RequestsLibrary keywords, sessionless calls, several calls in one test, loops,
...               conditions, and a resource file the agent must refuse to read.
Library           RequestsLibrary
Resource          ../resources/shop_api.resource
Resource          ../notes.txt
Suite Setup       Open Shop Sessions

*** Test Cases ***
Old style request
    [Tags]    id:FX-040
    ${resp}=    Get Request    shop    /products/1
    Should Be Equal As Strings    ${resp.status_code}    200

Sessionless full URL
    [Tags]    id:FX-041
    ${resp}=    GET    ${BASE_URL}/products/1    expected_status=200

Several calls in a row
    [Tags]    id:FX-042
    ${id}=    Create Product    Flow Item
    ${read}=    GET On Session    shop    /products/${id}
    Status Should Be    200    ${read}
    DELETE On Session    shop    /products/${id}    expected_status=204
    GET On Session    shop    /products/${id}    expected_status=404

Loop and condition
    [Tags]    id:FX-043
    FOR    ${pid}    IN    1    2    3
        ${resp}=    GET On Session    shop    /products/${pid}
    END
    IF    ${resp.status_code} == 200
        Log    ok
    ELSE
        Fail    not ok
    END

Keyword from a file that is not read
    [Tags]    id:FX-044
    Check Inventory Levels    shop

Retry until it works
    [Tags]    id:FX-045
    Wait Until Keyword Succeeds    3x    1s    Product "1" Should Exist

*** Settings ***
Documentation     The basics of RESTinstance.
Library           REST    http://localhost:4000

*** Test Cases ***
RESTinstance product
    [Tags]    id:FX-050
    Set Headers    {"Authorization": "Bearer rest-literal-token-998877"}
    GET    /products/1
    Integer    response status    200
    String    response body name

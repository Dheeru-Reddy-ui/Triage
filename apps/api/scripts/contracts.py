"""Positive examples against the isolated PGlite contract fixture only."""
import os
import schemathesis

url = "http://127.0.0.1:" + str(int(os.environ["TRIAGE_TEST_PORT"]))
schema = schemathesis.openapi.from_url(url + "/openapi.json")
headers = {"Authorization": "Bearer " + os.environ["TRIAGE_TEST_TOKEN"]}
change = "K4DK900231"
target = "K4P"
checks = []


def run(path, method="GET", body=None, params=None, query=None, expected=200):
    args = {"path_parameters": params, "query": query}
    if body is not None:
        args.update(body=body, media_type="application/json")
    case = schema[path][method].Case(**args)
    response = case.call(base_url=url, headers=headers)
    print(method, path, response.status_code)
    checks.append(response.status_code)
    if response.status_code != expected:
        raise RuntimeError("Unexpected response for " + path)
    return response


for path in ["/healthz", "/v1/meta", "/v1/me", "/v1/landscape", "/v1/changes", "/v1/reviews",
             "/v1/bridge", "/v1/analytics", "/v1/analytics/drift", "/v1/incidents", "/v1/imports", "/v1/releases"]:
    run(path)
run("/v1/changes/{id}", params={"id": change}, query={"target": target})
run("/v1/plans", "POST", {"bundle": [change], "target": target})
run("/v1/simulations", "POST", {"order": [change], "target": target})
run("/v1/objects/{name}/blast-radius", params={"name": "PROG:ZR_SD_PRICING"}, query={"target": target})
run("/v1/changes/import", "POST", {"csv": "TRKORR,AS4USER,AS4TEXT,Ticket\nK4DK998855,PRIYA,Example,FI-100"})
queued = run("/v1/reviews/queue", "POST", [{"change": change, "target": target}], expected=202).json()
run("/v1/reviews/queue/{id}", params={"id": queued["ids"][0]})
review = run("/v1/reviews", "POST", {"change": change, "target": target}).json()
run("/v1/reviews/{id}", params={"id": review["id"]})
run("/v1/reviews/{id}/events", params={"id": review["id"]})
print("Schemathesis positive checks", len(checks), "5xx", sum(code >= 500 for code in checks))

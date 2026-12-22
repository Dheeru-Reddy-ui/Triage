import { check } from "k6";
import http from "k6/http";
export const options = {
  iterations: 1,
  thresholds: {
    http_req_duration: ["p(95)<300"],
    "http_req_duration{step:enqueue}": ["p(95)<300"],
    http_req_failed: ["rate==0"],
    checks: ["rate==1"],
  },
};
export default function () {
  const url = __ENV.BASE + "/v1/reviews/queue";
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + __ENV.TOKEN };
  const batch = Array.from({ length: 100 }, (_, i) => ({
    change: ["K4DK900224", "K4DK900231", "K4DK900240"][i % 3],
    target: "K4P",
  }));
  const res = http.post(url, JSON.stringify(batch), { headers, tags: { step: "enqueue" } });
  if (!check(res, { "100 jobs accepted": (r) => r.status === 202 && new Set(r.json("ids")).size === 100 }))
    return;
  for (const response of http.batch(
    res
      .json("ids")
      .map((id) => ({ method: "GET", url: url + "/" + id, params: { headers, tags: { step: "status" } } })),
  )) {
    check(response, { "job queued": (r) => r.status === 200 && r.json("status") === "queued" });
  }
}

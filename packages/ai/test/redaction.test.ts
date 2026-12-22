import { expect, it } from "vitest";
import { redactTrace } from "../src/agent/redaction";

it("scrubs nested headers, provider keys and credentials without altering evidence", () => {
  const s = "example-sensitive-value-123";
  const event = {
    headers: { Authorization: s },
    calls: [
      { apiKey: s, url: "https://user:" + s + "@example.org/?token=" + s, text: "Bearer " + s + " sk-" + s },
    ],
    count: 4,
  };
  const safe = redactTrace(event);
  expect(JSON.stringify(safe)).not.toContain(s);
  expect(safe.count).toBe(4);
  expect(event.headers.Authorization).toBe(s);
});

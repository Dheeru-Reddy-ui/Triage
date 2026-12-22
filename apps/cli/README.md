# @triage/cli

Set TRIAGE_TOKEN to a token scoped to reviews:write. Set TRIAGE_API_URL to your trusted API origin. It defaults to http://localhost:8040.

```sh
triage review K4DK900231 --target K4P --format sarif > triage.sarif
```

Formats include text, json and sarif. Exit 0 means PASS or WARN, 2 means BLOCK, and 1 means the request or configuration failed. Pass --key to deduplicate a retried review.

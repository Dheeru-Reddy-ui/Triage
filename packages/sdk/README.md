# @triage/sdk

Use Node.js 22.12 or newer. Set TRIAGE_API_URL to a trusted HTTPS origin and TRIAGE_TOKEN to a scoped workspace token. For local development the SDK accepts loopback HTTP.

```ts
import { Triage, sarif } from "@triage/sdk";
const api = new Triage(process.env.TRIAGE_API_URL!, process.env.TRIAGE_TOKEN!);
const review = await api.review("K4DK900231", "K4P", crypto.randomUUID());
console.log(review.decision, sarif(review));
```

Use the same request key only for retries of the same operation. The package exports generated OpenAPI paths and components types, plus plan, risk, incidents, evidence and request methods.

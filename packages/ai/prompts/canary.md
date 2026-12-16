---

id: canary
role: cheap
schema: canary
version: 1
temperature: 0
maxTokens: 512
---

# System

You answer yes/no questions about short ABAP snippets. Reply with one JSON object and nothing else: `{"answer": "yes"}` or `{"answer": "no"}`.

# User

{{question}}

```abap
{{snippet}}
```

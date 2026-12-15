# Held-out set H (sealed)

H holds 120 gate scenarios for a fictional company, Orrin Foods (systems O1D → O1Q → O1P). They were
written and labeled with [gate policy v1](../../docs/gate-policy.md) and sealed on 15 Dec 2026, **before
any engine code existed**. This is the pre-registration step of the plan (P0): the labels can't drift
toward whatever the engine ends up doing.

| File | What it is |
|---|---|
| `heldout.yaml.age` | The cases, as one age-encrypted bundle (X25519 recipient, ASCII armor) |
| `SEAL.json` | Hashes, per-file hashes, counts per decision and class, and the limitations below |
| `OPENED.json` | Appears once, when H is opened at launch (P19) |

**Plaintext SHA-256:** `5ce44e860956eb9476b4ee8a61d5c89193a7f070e84d59c466ffb2a70dfea31f`
**Ciphertext SHA-256:** `7696355eb0140cfee49f58f111af49cd335c6cabcaf47991a1f96e37f73376dd`

## Contents

| Decision | Cases |
|---|---|
| BLOCK | 72 |
| WARN | 15 |
| PASS | 33 |

| Class (check) | Cases | | Class (check) | Cases |
|---|---|---|---|---|
| missing_dependency | 14 | | code_rules | 15 |
| sequence | 9 | | ticket_policy | 6 |
| downgrade | 8 | | parallel_collision | 5 |
| syntax_target | 11 | | customizing_conflict | 5 |
| ddic_consistency | 11 | | incomplete_tasks | 4 |
| component_level | 6 | | deleted_referenced | 5 |
| critical_object | 5 | | template_protection | 4 |
| clean (harmless changes) | 12 | | | |

118 cases target the production system and 2 the test system. Each class has PASS controls next to
its BLOCK and WARN cases, so a check that fires on everything loses points.

## Commands

```powershell
pnpm heldout:verify
```

`verify` checks the ciphertext against `SEAL.json`. With the key in `.secrets/heldout.agekey` it also
decrypts in memory and checks the plaintext hash and the counts. It prints counts only.

```powershell
pnpm --filter @triage/evals heldout:open
```

`open` runs once, at launch. It needs a clean working tree, records the commit under evaluation in
`OPENED.json`, writes the cases to `opened/`, and refuses every later run.

The key is not in git. Without `.secrets/heldout.agekey`, H can't be opened, so keep a backup of it.

## Limitations

- The same builder (Claude, an AI model, in one working session) wrote H and then writes the engine.
  Sealing stops anyone from re-reading or tuning against H's exact content from now on; it can't
  remove what the author already knows about the case designs. Read H's results as a check against
  labels fixed before any engine code existed, not as an independent blind test. The live set (L) and
  cases written by other people are the blind tests.
- H was written from general SAP transport-management knowledge; no external source was recorded per case.
- Deleting the plaintext was best effort (overwrite, then unlink). SSD wear levelling, file history,
  backups and the authoring session's transcript can keep copies.
- Labels follow gate policy v1. Where the policy makes a judgment call, H records that call; it isn't
  a claim about how every SAP team would rule.

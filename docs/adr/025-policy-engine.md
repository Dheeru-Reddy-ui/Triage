# ADR-025: Release policies are Rego, evaluated by TRiage's interpreter of the Rego v1 subset until OPA is approved

- Status: accepted (the plan's engine, OPA compiled to WASM, replaces the interpreter once the `opa`
  binary is approved)
- Date: 2026-12-18

## Context

Plan P9 asks for policy-as-code in Rego: the six controls ReleaseOwl's DevOps 360 sells (template
protection, critical objects, urgent fixes, conditional workflows, digital signatures, test
evidence), separation of duties, change freezes and a required ticket. Workspaces edit the pack in a
Monaco editor, CI runs `opa test`, and a backtest replays the last 90 days in under 5 seconds. The
plan's stack evaluates Rego compiled to WASM with `@open-policy-agent/opa-wasm` 1.10.

Compiling Rego to WASM needs the `opa` binary (`opa build -t wasm`). This build installs binaries
only with the owner's approval, and `opa` isn't approved yet. npm has no maintained pure-JS Rego
evaluator: OPA's own JS package is the WASM runtime and needs the compiled module.

## Decision

**The Rego sources are the source of truth** (`packages/policies/rego/triage`). They're Rego v1 as
OPA reads it, and their tests are ordinary `*_test.rego` modules. CI's `policies` job runs
`opa check` and `opa test` on them. The job is written but hasn't run yet: nothing has been pushed.
The screen's "Save draft and test" runs the same tests through the interpreter.

**TRiage evaluates them with its own interpreter of the Rego v1 subset** (`packages/policies/src`,
about 3,300 lines): a lexer, a parser for Rego v1 syntax, and a compiler from rules to closures that
evaluate top-down with backtracking. `pnpm test` runs every Rego test in the pack through it, one
vitest test each. It covers:

- complete, partial set and partial object rules, functions, `default`, `else`, and rules spread
  over several definitions. Conflicting values are an error, as in OPA.
- `some`, `some … in`, `every`, `not`, `with` on `input` and `data` paths (rules included),
  comprehensions, unification and destructuring, refs that iterate (`x[_]`, `x[i]`), imports and
  aliases.
- about 80 built-ins: strings, `sprintf` with Go's verbs, `regex.*` (RE2 syntax translated for the
  flags and anchors Rego uses), `glob.match` with OPA's delimiter rules, objects, arrays, sets,
  numbers, `time.*` in UTC, `json.*`, `base64.*`, `print` and `trace`.

Where it differs from OPA, it is stricter and fails closed:

| OPA                                                                      | The interpreter                                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Reorders a body's expressions so each variable is bound before it's used | Runs them in the written order. A variable used before it's assigned is a compile error ("var x is unsafe")  |
| Built-in type errors make the expression undefined (unless strict)       | A type error stops the evaluation (OPA's `strict-builtin-errors`). The decision throws and the caller denies |
| Arbitrary-precision numbers                                              | JavaScript doubles: integers are exact to 2^53, and nanosecond times to a few hundred nanoseconds            |
| Network and runtime built-ins (`http.send`, `opa.runtime`, …)            | Not provided: an undefined function is a compile error                                                       |
| No step limit by default                                                 | A budget of 5,000,000 iterations per evaluation, recursion detection, a call depth of 200                    |

Sets and objects iterate in Rego's sorted order. Function results are memoised within one
evaluation (Rego functions are pure).

**The pack** (`rego/triage`):

- `release.rego`: the entry point. `decision := {allow, deny, warn}` collects every control's
  findings, each tagged with its control and level. `config/data.json` sets each control to `deny`,
  `warn` or `off`.
- `controls/*.rego`: template, critical, urgent, conditional, signatures, evidence, sod, freeze,
  ticket and override. `override` keeps one override from undoing the pack: a release manager may
  go past a gate's block or a window with a reason, but the policy's own denial only by the roles in
  `config.override.policy_roles` (admins by default).
- `lib/people.rego` and `lib/objects.rego`. Object patterns work like the gate's patterns: `*`
  matches anything, every other character is literal, or a regex when the pattern starts with `^`
  or ends with `$`.
- Tests next to each module, with shared inputs in `fixtures_test.rego`. A mutation check (one
  condition flipped in each control) failed the pack's tests every time. The one survivor, removing
  the missing-control guard, is covered by a TypeScript test.

**Failing closed, at every level.** If a control's package goes missing, `controls` is undefined
and `allow` is false (`is_object(controls)`). `ReleasePolicy.decide` throws when the pack doesn't
compile, when evaluation fails, when the decision is undefined or malformed, or when it allows
something it also denies. Callers treat a throw as a denial with the reason attached. A workspace's
pack version becomes active only when its tests pass.

**Where it decides.** At three points: every approval (`approve`, before the decision counts), every
override (`override`), and a release's policy stage before production (`deploy`). The input is the
release, its changes as the landscape has them (objects, packages, tests), the approvals so far with
their signatures and evidence, the change calendar, and who acts, with their roles and SAP users.
Each decision is stored with that input, its findings and the pack's hash, and audited.

**Versions.** A workspace changes the pack by saving a version of one file. A version starts as a
draft with the pack's tests run against it, and becomes active only while they pass, retiring the
version before it; retiring the active version returns the file to the shipped one. The tests run
against the shipped configuration (`testFilesOf`), because the configuration is the workspace's to
set; `checkConfig` checks it instead: each control's mode, the people map, and that the pack still
decides the fixtures' approve, override and deploy inputs. Every step is audited.

**Backtests.** A backtest replays the recorded inputs of a window (90 days unless given) under the
pack with a draft in place, and counts what would change: decisions, newly denied, newly allowed,
by rule, with samples. It runs in the workspace's transaction and keeps its result.

**Embedding.** The API ships as one esbuild bundle, so `scripts/embed.mjs` writes the pack into
`src/pack/files.generated.ts`, and a test fails while that copy differs from `rego/`. A workspace's
own versions of files are layered over the built-in ones by path (`layerFiles`). The pack's identity
is a SHA-256 over its deciding files' paths and hashes (`packHash`); tests don't count.

**Speed.** Bundled the way the API ships, a production decision over a release of three changes
(six objects, three affected tests, a full landscape) takes 0.31–0.35 ms, best of seven rounds of
2,000 on this machine. That is about 3 seconds for 9,000 decisions, 90 days at 100 decisions a day.
That speed came from compiling single-valued terms to direct evaluation, memoising functions, scalar
map keys, a cheap canonical encoding for keys, and building each glob pattern once per decision.
The whole replay, database reads included, takes 2.4–3.2 seconds for 9,000 decisions over 90 days
(`policy.test.ts`, "the backtest"), within the plan's 5 seconds.
On a CI runner, which shares a few cores with the other packages' tests, the same test allows 20
seconds, so the 5-second limit is checked on a developer machine only.

## Consequences

- TRiage maintains an interpreter, and it could drift from OPA. Two things guard against that: the
  pack's tests run in both engines (`opa test` in CI, vitest locally), and anything outside the
  subset fails to compile instead of being guessed at.
- Swapping in OPA later is contained. `ReleasePolicy` (`decide`, `config`, `hash`) and `testPack`
  are the only entry points. With the binary approved, `opa build -t wasm -e triage/release/decision`
  compiles the layered pack, and `@open-policy-agent/opa-wasm` evaluates it behind the same
  interface. Replaying recorded decisions under both engines, before switching, would show any
  difference.
- The editor's diagnostics come from the interpreter's errors, which carry a file, line and column;
  `/app/policies` marks them in Monaco.

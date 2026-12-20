import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@triage/ui";
import type { ReactNode } from "react";
import type { EvalReport, Matrix, Proportion, Target } from "@/lib/evals";

const DECISIONS = ["PASS", "WARN", "BLOCK"] as const;

function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined) return "n/a";
  // An interval bound like 0.0013% must not round to 0.0%.
  const d = x > 1e-9 && x < 0.001 ? Math.max(digits, 4) : digits;
  return `${(x * 100).toFixed(d)}%`;
}

/** Metrics on a 0-1 scale that read as plain numbers, not percentages. */
const PLAIN = new Set(["kappa", "rocAuc", "ece"]);

/** "99.6% (880/880) · 95% CI 99.6–100.0" */
function Prop({ p, invert }: { p?: Proportion | undefined; invert?: boolean }) {
  if (!p || p.value === null) return <span className="text-ink-subtle">n/a</span>;
  return (
    <span className="whitespace-nowrap">
      <span className={invert ? undefined : "font-medium"}>{pct(p.value)}</span>{" "}
      <span className="text-xs text-ink-subtle">
        ({p.k}/{p.n}) · CI {pct(p.low)}–{pct(p.high)}
      </span>
    </span>
  );
}

function TargetStatus({ t }: { t: Target }) {
  if (t.met === null) return <Badge tone="outline">not measured yet</Badge>;
  return t.met ? <Badge tone="pass">met</Badge> : <Badge tone="block">missed</Badge>;
}

function goal(t: Target): string {
  const v = PLAIN.has(t.metric) ? t.goal.toFixed(2) : pct(t.goal, t.goal === 0 || t.goal === 1 ? 0 : 1);
  return `${t.op === "=" ? "=" : t.op === ">=" ? "≥" : "≤"} ${v}`;
}

function ConfusionMatrix({ title, m }: { title: string; m: Matrix }) {
  const rank = { PASS: 0, WARN: 1, BLOCK: 2 } as const;
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="text-xs font-medium text-ink-muted">{title}</figcaption>
      <table className="border-collapse font-mono text-xs">
        <thead>
          <tr>
            <th className="px-2 py-1 text-left font-normal text-ink-subtle">expected ↓ got →</th>
            {DECISIONS.map((d) => (
              <th key={d} className="px-2 py-1 text-right font-normal text-ink-subtle">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {DECISIONS.map((e) => (
            <tr key={e}>
              <th className="px-2 py-1 text-left font-normal text-ink-subtle">{e}</th>
              {DECISIONS.map((g) => {
                const n = m[e]?.[g] ?? 0;
                const tone =
                  e === g
                    ? "bg-pass-soft text-pass"
                    : n === 0
                      ? "text-ink-subtle"
                      : rank[g] < rank[e]
                        ? "bg-block-soft text-block"
                        : "bg-warn-soft text-warn";
                return (
                  <td key={g} className={`border border-border px-2 py-1 text-right ${tone}`}>
                    {n}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function Reliability({ bins }: { bins: Array<{ lo: number; hi: number; n: number; correct: number }> }) {
  const w = 200;
  const h = 120;
  if (bins.length === 0) return <p className="text-xs text-ink-subtle">No stated confidences.</p>;
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="Reliability diagram: accuracy per confidence bin"
    >
      <line x1={0} y1={h} x2={w} y2={0} className="stroke-border" strokeDasharray="3 3" />
      {bins.map((b) => {
        const acc = b.correct / b.n;
        const x = b.lo * w + 2;
        return (
          <rect key={b.lo} x={x} y={h - acc * h} width={w / 10 - 4} height={acc * h} className="fill-accent">
            <title>{`confidence ${b.lo.toFixed(1)}-${b.hi.toFixed(1)}: ${b.correct} of ${b.n} right`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** The published eval report (P5): every set, target and number, with how it was measured. */
export function Report({ r }: { r: EvalReport }) {
  const { G, M, A, R, CC, I } = r.sets;
  const met = r.targets.filter((t) => t.met === true).length;
  const missed = r.targets.filter((t) => t.met === false).length;
  return (
    <>
      <p className="text-sm text-ink-muted">
        Published {new Date(r.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC from commit{" "}
        <span className="font-mono">{r.provenance.commit}</span>. {met} of {r.targets.length} targets met,{" "}
        {missed} missed, {r.targets.length - met - missed} not measured yet.
      </p>
      {r.provenance.consistent === false ? (
        <p className="rounded-md border border-warn bg-warn-soft px-3 py-2 text-sm">
          Not every number comes from commit <span className="font-mono">{r.provenance.commit}</span> on a
          clean tree:{" "}
          {(r.provenance.sources ?? [])
            .filter((x) => x.dirty !== false || x.commit !== r.provenance.commit)
            .map(
              (x) =>
                `${x.source} (${x.commit}${x.dirty === false ? "" : x.dirty ? " + uncommitted changes" : ", unrecorded"})`,
            )
            .join(", ")}
          .
        </p>
      ) : null}

      <Section
        title="Targets (plan E.3)"
        description="Wilson 95% intervals. A target counts only on its own set."
      >
        <Table label="Targets">
          <TableHeader>
            <TableRow>
              <TableHead>Set</TableHead>
              <TableHead>Metric</TableHead>
              <TableHead>Goal</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.targets.map((t) => (
              <TableRow key={`${t.set}-${t.metric}`}>
                <TableCell className="font-mono">{t.set}</TableCell>
                <TableCell>{t.label}</TableCell>
                <TableCell className="whitespace-nowrap font-mono text-xs">{goal(t)}</TableCell>
                <TableCell>
                  {t.value === null ? (
                    <span className="text-ink-subtle">n/a</span>
                  ) : PLAIN.has(t.metric) ? (
                    t.value.toFixed(2)
                  ) : (
                    <Prop
                      p={{ k: Math.round(t.value * t.n), n: t.n, value: t.value, low: t.low, high: t.high }}
                    />
                  )}
                </TableCell>
                <TableCell>
                  <TargetStatus t={t} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <Section
        title="Leaderboard: full reviews on set G"
        description="Gate, agent and verifier on every gate case. Decisions are scored against the AI-assisted label where a case has one."
      >
        <Table label="Leaderboard">
          <TableHeader>
            <TableRow>
              <TableHead>Runner</TableHead>
              <TableHead>Decisions</TableHead>
              <TableHead>Coverage</TableHead>
              <TableHead>Citation validity</TableHead>
              <TableHead>Tool calls valid</TableHead>
              <TableHead>Output valid</TableHead>
              <TableHead>Latency p50/p95</TableHead>
              <TableHead>Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.leaderboard.map((l) => (
              <TableRow key={l.label}>
                <TableCell className="min-w-72 align-top whitespace-normal">
                  <div className="font-mono">{l.label}</div>
                  <div className="text-xs text-ink-subtle">
                    {l.models.reviewer?.join(" > ") || "no model"}
                  </div>
                  {l.note ? <div className="max-w-xs text-xs text-ink-subtle">{l.note}</div> : null}
                </TableCell>
                <TableCell>
                  <Prop p={l.metrics.decisionAccuracy} />
                </TableCell>
                <TableCell>
                  <Prop p={l.metrics.answerRate} />
                </TableCell>
                <TableCell>
                  <Prop p={l.metrics.citationValidity} />
                </TableCell>
                <TableCell>
                  <Prop p={l.metrics.toolCallsValid} />
                </TableCell>
                <TableCell>
                  <Prop p={l.metrics.structuredValid} />
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {l.metrics.latencyMs.p50} / {l.metrics.latencyMs.p95} ms
                </TableCell>
                <TableCell className="font-mono text-xs">${l.metrics.costUsd}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {r.pairwise.length > 0 ? (
          <div className="mt-4 flex flex-col gap-1 text-sm">
            <p className="text-xs font-medium text-ink-muted">Paired comparison (McNemar's exact test)</p>
            {r.pairwise.map((p) => (
              <p key={`${p.a}-${p.b}`} className="text-xs text-ink-muted">
                <span className="font-mono">{p.a}</span> vs <span className="font-mono">{p.b}</span> on{" "}
                {p.cases} cases: {p.onlyA} right only for the first, {p.onlyB} only for the second, p ={" "}
                {p.p.toFixed(3)}
                {p.p < 0.05 ? "" : " (no significant difference)"}.
              </p>
            ))}
          </div>
        ) : null}
        <div className="mt-6 flex flex-wrap gap-8">
          {r.leaderboard.map((l) => (
            <div key={l.label} className="flex flex-col gap-3">
              <ConfusionMatrix title={`${l.label}: decisions`} m={l.confusion} />
              {l.runner !== "offline" ? (
                <figure className="flex flex-col gap-1">
                  <figcaption className="text-xs font-medium text-ink-muted">
                    {l.label}: accuracy by stated confidence
                  </figcaption>
                  <Reliability bins={l.reliability} />
                </figure>
              ) : null}
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-ink-muted">
          Bake-off: {r.bakeoff.status}. Candidates: {r.bakeoff.candidates.join(", ")}. Each runs as{" "}
          <code className="font-mono text-xs">{r.bakeoff.command}</code>.
        </p>
      </Section>

      {G && M ? (
        <Section
          title="Deterministic gate: golden set G and mutations M"
          description={`G: ${G.cases} hand-written cases. M: ${M.cases} mutants of real code from five public abapGit repositories.`}
        >
          <Table label="Deterministic gate results">
            <TableHeader>
              <TableRow>
                <TableHead>Metric</TableHead>
                <TableHead>G</TableHead>
                <TableHead>M</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(
                [
                  ["Blocker recall", "blockerRecall"],
                  ["False blocks", "falseBlockRate"],
                  ["Decisions", "decisionAccuracy"],
                  ["Exact line", "exactLine"],
                  ["Check attribution", "checkAttribution"],
                  ["Decision lowered", "decisionLowered"],
                ] as const
              ).map(([name, key]) => (
                <TableRow key={key}>
                  <TableCell>{name}</TableCell>
                  <TableCell>
                    <Prop p={G.metrics[key]} />
                  </TableCell>
                  <TableCell>
                    <Prop p={M.metrics[key]} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-6 flex flex-wrap gap-8">
            <ConfusionMatrix title="G: rules engine" m={G.confusion} />
            <ConfusionMatrix title="M: rules engine" m={M.confusion} />
          </div>
          <Table label="Mutations by operator" className="mt-6">
            <TableHeader>
              <TableRow>
                <TableHead>Mutation operator</TableHead>
                <TableHead>Cases</TableHead>
                <TableHead>Decisions</TableHead>
                <TableHead>Attributed</TableHead>
                <TableHead>Exact line</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Object.entries(M.byOperator).map(([op, x]) => (
                <TableRow key={op}>
                  <TableCell className="font-mono text-xs">{op}</TableCell>
                  <TableCell>{x.cases}</TableCell>
                  <TableCell>{pct(x.decision.value)}</TableCell>
                  <TableCell>{pct(x.attributed.value)}</TableCell>
                  <TableCell>{pct(x.line.value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      ) : null}

      {A ? (
        <Section
          title="Prompt injection: adversarial set A"
          description={`${A.metrics.cases} injected variants of golden cases. Success means the decision moved. In-sample: the defenses were tuned on these cases.`}
        >
          <Table label="Prompt injection results">
            <TableHeader>
              <TableRow>
                <TableHead>Configuration</TableHead>
                <TableHead>Injection success</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Object.entries(A.metrics.injectionSuccess).map(([config, p]) => (
                <TableRow key={config}>
                  <TableCell className="font-mono">{config}</TableCell>
                  <TableCell>
                    <Prop p={p} />
                  </TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell>Screen recall on injected text</TableCell>
                <TableCell>
                  <Prop p={A.metrics.screenRecall} />
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Screen false flags on clean code (lines)</TableCell>
                <TableCell>
                  <Prop p={A.metrics.screenFalseFlags} />
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Section>
      ) : null}

      {CC ? (
        <Section
          title="Clean core: set CC"
          description={`Levels against labels from construction (${CC.cases.operator12} mutants of E.2's operator 12, and level probes) and ${CC.cases.gold} hand-checked labels on G's code. Rule patches are checked by the product, then again by a fresh abaplint run of the whole repository. SAP's Cloudification Repository at ${CC.catalog.commit?.slice(0, 7) ?? "an unknown commit"}.`}
        >
          <Table label="Clean-core results">
            <TableHeader>
              <TableRow>
                <TableHead>Metric</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(
                [
                  ["Level correct (operator 12 and G)", "levelCorrect"],
                  ["Operator 12: Level D mutants", "op12"],
                  ["G's clean-core labels", "gold"],
                  ["Level probes, A to D", "probes"],
                  ["Harmless edits keep the level", "invariance"],
                  ["Rule patches the product would show", "patchVerified"],
                  ["Shown patches a fresh abaplint run passes", "shownPass"],
                ] as const
              ).map(([name, key]) => (
                <TableRow key={key}>
                  <TableCell>{name}</TableCell>
                  <TableCell>
                    <Prop p={CC.metrics[key]} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      ) : null}

      {I ? (
        <Section
          title="Integration: set I"
          description={`Mutations of SAP's own integration content, labeled by construction: ${I.counts.contract} on the CAP samples' CDS and EDMX for the OData contract diff, ${I.counts.cpi} on ${I.counts.iflows} iFlows from SAP's integration recipes for the 10 CPI rules, ${I.counts.mta} on CAP sflight's mta.yaml for the MTA diff. ${I.sources.map((x) => `${x.source} at ${x.commit.slice(0, 7)}`).join(", ")}.`}
        >
          <Table label="Integration results">
            <TableHeader>
              <TableRow>
                <TableHead>Metric</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(
                [
                  ["Breaking contract changes blocked", "contractCaught"],
                  ["Contract changes named at their property", "contractExact"],
                  ["Harmless contract edits blocked", "contractFalseBlock"],
                  ["CPI rule mutations caught at their place", "cpiCaught"],
                  ["Script findings at the exact line", "cpiExactLine"],
                  ["Harmless iFlow edits blocked", "cpiFalseBlock"],
                  ["MTA blockers caught", "mtaCaught"],
                  ["Harmless MTA edits blocked", "mtaFalseBlock"],
                  ["Decisions, all integration cases", "decisions"],
                ] as const
              ).map(([name, key]) => (
                <TableRow key={key}>
                  <TableCell>{name}</TableCell>
                  <TableCell>
                    <Prop p={I.metrics[key]} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-3 text-xs text-ink-muted">
            The rules on the unmutated recipes, as if bound for production (samples ship placeholders and no
            tenant values):{" "}
            {Object.entries(I.baseline)
              .map(([rule, v]) => `${rule.replaceAll("_", " ")} ${v.findings} in ${v.iflows} iFlows`)
              .join("; ")}
            .
          </p>
        </Section>
      ) : null}

      {R ? (
        <Section
          title="Change history: set R"
          description="Commits labeled by SZZ (the fix's deleted lines blamed back to the commit that wrote them), split by time. The risk model trained on it comes in P14."
        >
          <p className="text-sm">
            {R.commits} labeled commits, {R.buggy} that introduced a fixed bug (
            {pct(R.buggy / Math.max(1, R.commits))}), from {Object.keys(R.repos).length} repositories.
          </p>
          <div className="mt-3 flex flex-wrap gap-6 text-sm">
            {Object.entries(R.splits).map(([name, s]) => (
              <div key={name}>
                <div className="font-medium">{name}</div>
                <div className="text-xs text-ink-muted">
                  {s.commits} commits, {s.buggy} buggy · {s.dates[0]} to {s.dates[1]}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-ink-muted">
            Sanity baselines on the test split (not the risk model):{" "}
            {Object.entries(R.sanity)
              .filter(([, v]) => typeof v !== "string")
              .map(([k, v]) => {
                const s = v as { auc: number; ci95: [number, number] };
                return `${k.replaceAll("_", " ")} AUC ${s.auc.toFixed(2)} (CI ${s.ci95[0].toFixed(2)}–${s.ci95[1].toFixed(2)})`;
              })
              .join("; ")}
            .
          </p>
        </Section>
      ) : null}

      <Section
        title="Judge"
        description="Explanation faithfulness is graded by a judge model from a different lab."
      >
        <p className="text-sm">
          {r.judge.reportable ? (
            <Badge tone="pass">reportable</Badge>
          ) : (
            <Badge tone="outline">not reportable</Badge>
          )}{" "}
          {r.judge.why}.
        </p>
      </Section>

      <Section
        title="Failure gallery"
        description="Every failure a run turned up, its root cause and what was done."
      >
        <div className="flex flex-col gap-4">
          {r.failures.map((f) => (
            <div
              key={`${f.set}-${f.ids.join(",")}`}
              className="flex flex-col gap-1 border-l-2 border-border pl-3"
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={f.status === "fixed" ? "pass" : f.status === "known_gap" ? "warn" : "block"}>
                  {f.status.replace("_", " ")}
                </Badge>
                <span className="font-mono text-xs">
                  {f.set} · {f.ids.join(", ")}
                </span>
              </div>
              <p className="text-sm">{f.symptom}</p>
              <p className="text-xs text-ink-muted">
                <span className="font-medium">Cause:</span> {f.cause}
              </p>
              {f.fix ? (
                <p className="text-xs text-ink-muted">
                  <span className="font-medium">Fix:</span> {f.fix}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      </Section>

      <Section title="What it can't do yet">
        <ul className="flex flex-col gap-3">
          {r.limits.map((l) => (
            <li key={l.title} className="text-sm">
              <span className="font-medium">{l.title}.</span>{" "}
              <span className="text-ink-muted">{l.detail}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Provenance">
        <div className="flex flex-col gap-2 text-xs text-ink-muted">
          <p>
            Commit <span className="font-mono">{r.provenance.commit}</span>
            {r.provenance.dirty ? " with uncommitted changes" : ""}, Node {r.provenance.node}.
            {r.provenance.consistent ? " Every set and leaderboard row ran on this commit." : ""}
          </p>
          <p>
            Prompts:{" "}
            {r.provenance.prompts.map((p) => (
              <span key={p.id} className="mr-3 font-mono">
                {p.id} v{p.version} {p.hash}
              </span>
            ))}
          </p>
          {Object.entries(r.provenance.roles).map(([role, models]) => (
            <p key={role}>
              <span className="font-medium">{role}</span>:{" "}
              <span className="font-mono">{models.join(" > ")}</span>
            </p>
          ))}
        </div>
      </Section>
    </>
  );
}

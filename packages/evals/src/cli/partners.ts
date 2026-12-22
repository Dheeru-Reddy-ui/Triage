import { runIntegration } from "../integration/eval";
import { loadIntegrationSources } from "../integration/sources";
import { repoRoot } from "../run/sets";

const sources = await loadIntegrationSources(repoRoot());
const result = runIntegration(sources);
if (!result.cases.length) throw Error("Missing integration evaluation cases");
for (const name of [
  "Microsoft",
  "Salesforce",
  "Amazon",
  "Google",
  "Oracle",
  "Workday",
  "OpenText",
  "ServiceNow",
  "IBM",
  "Adobe",
  "DocuSign",
  "Stripe",
  "PayPal",
  "Shopify",
  "Slack",
  "Ariba",
  "SuccessFactors",
]) {
  const group = result.cases.filter((c) => c.source.toLowerCase().includes(name.toLowerCase()));
  if (group.length)
    console.log(
      name,
      group.length,
      group.filter((c) => c.correct).length,
      group.filter((c) => c.exact).length,
      group[0]?.source,
    );
}
console.log(result.cases.length, result.cases.filter((c) => c.correct).length);
if (result.cases.some((c) => !c.correct)) process.exitCode = 1;

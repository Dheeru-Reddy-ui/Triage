import { describe, expect, it } from "vitest";
import { bodyVariables } from "../src/cpi/rules";
import { conditionsAt, maskScript, namesRead, tokens, variablesFromNames } from "../src/cpi/script";
import {
  type CpiEnvironment,
  type CpiRuleContext,
  checkIflow,
  diffIflow,
  hostOf,
  type IflowModel,
  type IflowSpec,
  isNonProductionHost,
  isPlaceholder,
  normalizeIflow,
  parameterDrift,
  parameterKind,
  parameterValue,
  personalData,
  propertyKind,
  resolveValue,
  splitArguments,
  validateParameters,
} from "../src/index";

const LOG_SCRIPT = `import com.sap.gateway.ip.core.customdev.util.Message

def Message processData(Message message) {
    def body = message.getBody(String)
    def messageLog = messageLogFactory.getMessageLog(message)
    def logging = message.getProperty("EnablePayloadLogging")
    if (messageLog != null && logging == "true") {
        messageLog.addAttachmentAsString("Price list", body, "text/xml")
    }
    return message
}
`;

const SWITCH_ROW =
  "<row><cell id='Action'>Create</cell><cell id='Type'>constant</cell><cell id='Value'>{{EnablePayloadLogging}}</cell><cell id='Default'></cell><cell id='Name'>EnablePayloadLogging</cell><cell id='Datatype'></cell></row>";

/** Kestrel's Pricing iFlow, clean for PRD with PRD's values. */
const SPEC: IflowSpec = {
  id: "Pricing_Replication",
  version: "2.0.3",
  properties: { ServerTrace: "false" },
  parameters: {
    PricingEndpoint: "https://pricing-dev.kestrel.internal/api/prices",
    PricingCredential: "PRICING_DEV",
    EnablePayloadLogging: "true",
  },
  adapters: [
    {
      id: "MessageFlow_1",
      type: "HTTPS",
      direction: "sender",
      participant: "Commerce",
      properties: { urlPath: "/kestrel/pricing", xsrfProtection: "1", componentVersion: "1.5" },
    },
    {
      id: "MessageFlow_2",
      type: "HTTP",
      direction: "receiver",
      participant: "PricingService",
      properties: {
        httpAddressWithoutQuery: "{{PricingEndpoint}}",
        authenticationMethod: "Basic",
        credentialName: "{{PricingCredential}}",
        httpRequestTimeout: "60000",
        componentVersion: "1.16",
      },
    },
  ],
  steps: [
    {
      id: "CallActivity_1",
      name: "Set switches",
      activityType: "Enricher",
      properties: { propertyTable: SWITCH_ROW },
    },
    { id: "CallActivity_2", name: "Map prices", activityType: "Mapping", properties: {} },
    {
      id: "CallActivity_3",
      name: "Log payload",
      activityType: "Script",
      properties: { script: "LogPayload.groovy" },
    },
    { id: "SubProcess_1", name: "Exception Subprocess", activityType: "ErrorEventSubProcessTemplate" },
  ],
  mappings: ["src/main/resources/mapping/PriceList.mmap"],
  hashes: { "src/main/resources/mapping/PriceList.mmap": "3f2a9c1e0b7d4a55" },
  scripts: [{ path: "src/main/resources/script/LogPayload.groovy", source: LOG_SCRIPT }],
};

const ENVS: CpiEnvironment[] = [
  {
    name: "K4D",
    role: "DEV",
    parameters: {
      PricingEndpoint: "https://pricing-dev.kestrel.internal/api/prices",
      EnablePayloadLogging: "true",
    },
  },
  {
    name: "K4Q",
    role: "QAS",
    parameters: {
      PricingEndpoint: "https://pricing-qa.kestrel.internal/api/prices",
      EnablePayloadLogging: "true",
    },
  },
  {
    name: "K4P",
    role: "PRD",
    parameters: {
      PricingEndpoint: "https://pricing.kestrel.internal/api/prices",
      PricingCredential: "PRICING_PRD",
      EnablePayloadLogging: "false",
    },
    adapterMinimum: { "HTTP/receiver": "1.10" },
  },
];
const PRD = ENVS[2] as CpiEnvironment;

type Patch = (s: IflowSpec) => void;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
function iflow(patch?: Patch): IflowModel {
  const s = clone(SPEC);
  patch?.(s);
  return normalizeIflow(s);
}
const adapter = (s: IflowSpec, id: string) =>
  s.adapters?.find((a) => a.id === id) as { properties: Record<string, string> };
function run(patch?: Patch, ctx: Partial<CpiRuleContext> = {}, target: CpiEnvironment = PRD) {
  const env = ctx.target ?? target;
  return checkIflow(iflow(patch), { environments: ENVS, ...ctx, target: env });
}
const rules = (fs: ReturnType<typeof run>) =>
  fs.map((f) => `${f.severity} ${f.rule} ${f.ref}${f.line ? `:${f.line}` : ""}`);

describe("hosts", () => {
  it("reads hosts from URLs and bare names", () => {
    expect(hostOf("https://user@Pricing.Kestrel.internal:8443/x?y")).toBe("pricing.kestrel.internal");
    expect(hostOf("smtp.kestrel.internal:587")).toBe("smtp.kestrel.internal");
    expect(hostOf("/kestrel/pricing")).toBeUndefined();
  });
  it("tells test systems by name, by list and by reserved domain, not by top-level domain", () => {
    expect(isNonProductionHost("pricing-qa.kestrel.internal")).toBe(true);
    expect(isNonProductionHost("s4hdevci.rise-demo.sap.aws.dev")).toBe(true);
    expect(isNonProductionHost("api.example.com")).toBe(true);
    expect(isNonProductionHost("prices.kestrel.dev")).toBe(false);
    expect(isNonProductionHost("contest.kestrel.com")).toBe(false);
    expect(isNonProductionHost("perf01.kestrel.internal", ["perf01.kestrel.internal"])).toBe(true);
    expect(isNonProductionHost("a.lab.kestrel.internal", [".lab.kestrel.internal"])).toBe(true);
  });
});

describe("parameters", () => {
  it("knows placeholders, but not markup", () => {
    expect(isPlaceholder("<https://host:port/path>")).toBe(true);
    expect(isPlaceholder("FILLED_BY_CUSTOMER like https://host.com/api")).toBe(true);
    expect(isPlaceholder("host:port")).toBe(true);
    expect(isPlaceholder(SWITCH_ROW)).toBe(false);
    expect(isPlaceholder("https://pricing.kestrel.internal")).toBe(false);
  });
  it("resolves the manager's value, else the archive's", () => {
    const f = iflow();
    expect(parameterValue(f, PRD, "PricingEndpoint")).toMatchObject({ source: "environment" });
    expect(parameterValue(f, { ...PRD, parameters: {} }, "PricingEndpoint")).toMatchObject({
      source: "archive",
    });
    expect(resolveValue("{{PricingEndpoint}}/v2", f, PRD).value).toBe(
      "https://pricing.kestrel.internal/api/prices/v2",
    );
    expect(resolveValue("{{Nope}}", f, PRD).missing).toEqual(["Nope"]);
  });
  it("types properties by key and adapter", () => {
    expect(propertyKind("httpAddressWithoutQuery", "HTTP", "receiver")).toBe("endpoint");
    expect(propertyKind("address", "ProcessDirect", "receiver")).toBe("name");
    expect(propertyKind("host", "SFTP", "receiver")).toBe("host");
    expect(propertyKind("credentialName", "HTTP", "receiver")).toBe("credential");
    expect(propertyKind("xsrfProtection", "HTTPS", "sender")).toBe("flag");
    expect(propertyKind("retryOnConnectionFailure", "HTTP", "receiver")).toBe("flag");
    expect(propertyKind("httpRequestTimeout", "HTTP", "receiver")).toBe("number");
    expect(propertyKind("EnablePayloadLogging")).toBe("flag");
  });
  it("types a parameter by the properties that use it whole, else by its own name", () => {
    const f = iflow();
    expect(parameterKind(f, "PricingEndpoint")).toBe("endpoint");
    expect(parameterKind(f, "PricingCredential")).toBe("credential");
    // Used only inside a Content Modifier's table row: its name says it is a switch.
    expect(parameterKind(f, "EnablePayloadLogging")).toBe("flag");
  });
  it("validates per property and kind", () => {
    const f = iflow((s) => {
      adapter(s, "MessageFlow_2").properties.httpRequestTimeout = "{{Timeout}}";
    });
    const issues = validateParameters(f, { ...PRD, parameters: { ...PRD.parameters, Timeout: "60s" } });
    expect(issues.map((i) => `${i.name} ${i.problem}`)).toEqual(["Timeout not_a_number"]);
    const empty = validateParameters(iflow(), {
      ...PRD,
      parameters: { PricingEndpoint: "<https://host/x>" },
    });
    expect(empty.find((i) => i.name === "PricingEndpoint")).toMatchObject({
      problem: "placeholder",
      required: true,
    });
  });
  it("needs no credential when the adapter doesn't authenticate with one", () => {
    const f = iflow((s) => {
      const p = adapter(s, "MessageFlow_2").properties;
      p.authenticationMethod = "None";
      p.privateKeyAlias = "{{KeyAlias}}";
      delete s.parameters?.PricingCredential;
    });
    expect(
      validateParameters(f, {
        ...PRD,
        parameters: { PricingEndpoint: PRD.parameters.PricingEndpoint as string },
      }),
    ).toEqual([]);
  });
  it("skips values the flow builds at run time", () => {
    const f = iflow((s) => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a CPI expression, not a template literal
      adapter(s, "MessageFlow_2").properties.httpAddressWithoutQuery = "{{Host}}/api/${property.path}";
    });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a CPI expression, not a template literal
    expect(validateParameters(f, { ...PRD, parameters: { Host: "${property.host}" } })).toEqual([]);
  });
  it("finds drift between environments and tenants", () => {
    const f = iflow();
    const envs = [
      ENVS[1] as CpiEnvironment,
      {
        ...PRD,
        parameters: { ...PRD.parameters, PricingEndpoint: "https://pricing-qa.kestrel.internal/api/prices" },
      },
    ];
    const drift = parameterDrift(f, envs, { K4P: { EnablePayloadLogging: "true" } });
    expect(drift.map((d) => `${d.kind} ${d.name} ${d.environment}`).sort()).toEqual([
      "deployed_differs EnablePayloadLogging K4P",
      "missing_here PricingCredential K4Q",
      "same_endpoint PricingEndpoint K4P",
    ]);
  });
});

describe("scripts", () => {
  it("masks strings and comments but keeps offsets", () => {
    const src = `def a = "x;y" // c {\nif (a) { b() }`;
    const m = maskScript(src);
    expect(m.length).toBe(src.length);
    expect(m).not.toContain("x;y");
    expect(m).toContain("if (a) { b() }");
  });
  it("finds the conditions around a statement, across lines", () => {
    const masked = maskScript(LOG_SCRIPT);
    const at = masked.indexOf("messageLog.addAttachmentAsString");
    expect(conditionsAt(LOG_SCRIPT, masked, at)).toEqual(['if (messageLog != null && logging == "true")']);
    const two = 'def x = 1\nif (flag == "true")\n    log.add(body)\n';
    expect(conditionsAt(two, maskScript(two), two.indexOf("log.add"))).toEqual(['if (flag == "true")']);
  });
  it("reads properties, the variables that hold them, and the body", () => {
    expect(namesRead('message.getProperty("A") + headers.get("B") + message.getHeaders().get("C")')).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect([...variablesFromNames(LOG_SCRIPT)]).toEqual([["logging", "EnablePayloadLogging"]]);
    expect([...bodyVariables("def b = message.getBody(String)\ndef c = b.trim()\n")]).toEqual(["b", "c"]);
    expect(tokens("customerEmail.lastName")).toEqual(["customer", "email", "last", "name"]);
  });
  it("splits arguments at top-level commas only", () => {
    expect(splitArguments('"a,b", f(x, y), [1, 2]')).toEqual(['"a,b"', "f(x, y)", "[1, 2]"]);
  });
  it("tells personal data from labels and actions", () => {
    expect(personalData("customer.email")).toBe("email");
    expect(personalData("partner.firstName")).toBe("first name");
    expect(personalData('"Email sent"')).toBeUndefined();
    expect(personalData("send_email")).toBeUndefined();
  });
});

describe("the 10 CPI rules", () => {
  it("find nothing in the clean iFlow for PRD", () => {
    expect(run()).toEqual([]);
  });

  it("1: a non-production endpoint headed for PRD, from the manager or written into the adapter", () => {
    const qa = {
      ...PRD,
      parameters: { ...PRD.parameters, PricingEndpoint: "https://pricing-qa.kestrel.internal/api/prices" },
    };
    expect(rules(run(undefined, { target: qa }))).toEqual([
      "BLOCK non_production_endpoint adapter:MessageFlow_2",
    ]);
    const written = run((s) => {
      adapter(s, "MessageFlow_2").properties.httpAddressWithoutQuery = "https://pricing.example.com/api";
    });
    expect(rules(written)).toEqual(["BLOCK non_production_endpoint adapter:MessageFlow_2"]);
    expect(
      run(undefined, { target: { ...qa, role: "QAS" } }).filter((f) => f.rule === "non_production_endpoint"),
    ).toEqual([]);
  });

  it("2: payload logging, a block in PRD and a warning elsewhere, naming the switch to turn off", () => {
    const on = { ...PRD, parameters: { ...PRD.parameters, EnablePayloadLogging: "true" } };
    const [f] = run(undefined, { target: on });
    expect(f).toMatchObject({ rule: "payload_logging", severity: "BLOCK", line: 8 });
    expect(f?.message).toContain("EnablePayloadLogging is true for K4P (from {{EnablePayloadLogging}}");
    expect(rules(run(undefined, { target: ENVS[1] as CpiEnvironment }))).toEqual([
      "WARN payload_logging script:src/main/resources/script/LogPayload.groovy:8",
    ]);
    expect(rules(run((s) => void Object.assign(s.properties ?? {}, { ServerTrace: "true" })))).toEqual([
      "BLOCK payload_logging iflow",
    ]);
  });

  it("2: only the payload counts, and only in a script a step runs", () => {
    const constant = run((s) => {
      (s.scripts?.[0] as { source: string }).source = LOG_SCRIPT.replace(
        /if \(messageLog[\s\S]*?\n {4}\}\n/,
        'messageLog.addAttachmentAsString("Status", "sent", "text/plain")\n',
      );
    });
    expect(constant).toEqual([]);
    const orphan = run((s) => {
      s.steps = s.steps?.filter((x) => x.id !== "CallActivity_3");
      (s.scripts?.[0] as { source: string }).source = LOG_SCRIPT.replace('logging == "true"', "true");
    });
    expect(orphan).toEqual([]);
  });

  it("3: credentials in adapters, Content Modifier rows, shipped parameters and scripts, never echoed", () => {
    const secret = "test-kestrel-secret-0000";
    const findings = run((s) => {
      adapter(s, "MessageFlow_2").properties.password = secret;
      const step = s.steps?.[0] as { properties: Record<string, string> } | undefined;
      if (step)
        step.properties.headerTable = SWITCH_ROW.replace("{{EnablePayloadLogging}}", secret).replace(
          "EnablePayloadLogging</cell>",
          "x-api-key</cell>",
        );
      s.scripts?.push({
        path: "src/main/resources/script/Token.groovy",
        source: `def apiKey = "${secret}"\n`,
      });
    });
    expect(rules(findings)).toEqual([
      "BLOCK hardcoded_credential adapter:MessageFlow_2",
      "BLOCK hardcoded_credential script:src/main/resources/script/Token.groovy:1",
      "BLOCK hardcoded_credential step:CallActivity_1",
    ]);
    for (const f of findings) expect(`${f.message} ${f.excerpt}`).not.toContain(secret);
    const shipped = run((s) => {
      adapter(s, "MessageFlow_2").properties.password = "{{Password}}";
      Object.assign(s.parameters ?? {}, { Password: secret });
    });
    expect(rules(shipped)).toEqual(["BLOCK hardcoded_credential param:Password"]);
  });

  it("3: aliases, short literals and bearer prefixes are not credentials", () => {
    const f = run((s) => {
      adapter(s, "MessageFlow_2").properties.credentialName = "PRICING_PRD";
      s.scripts?.push({
        path: "src/main/resources/script/Header.groovy",
        source: 'String token = "init"\nmessage.setHeader("Authorization", "Bearer " + token)\n',
      });
    });
    expect(f).toEqual([]);
  });

  it("4: a main process without an exception subprocess; local processes are covered", () => {
    expect(
      rules(
        run((s) => {
          s.steps = s.steps?.filter((x) => x.id !== "SubProcess_1");
        }),
      ),
    ).toEqual(["WARN missing_exception_subprocess process:Process_1"]);
    const local = run((s) => {
      s.steps?.push({
        id: "CallActivity_4",
        activityType: "ProcessCallElement",
        properties: { processId: "Process_2" },
      });
      s.steps?.push({ id: "CallActivity_5", process: "Convert currencies", activityType: "Enricher" });
    });
    expect(local).toEqual([]);
  });

  it("5: CSRF off on an HTTPS sender, also through a parameter", () => {
    const f = run((s) => {
      adapter(s, "MessageFlow_1").properties.xsrfProtection = "{{Csrf}}";
      Object.assign(s.parameters ?? {}, { Csrf: "0" });
    });
    expect(rules(f)).toEqual(["WARN csrf_disabled adapter:MessageFlow_1"]);
    expect(f[0]?.message).toContain("from {{Csrf}} for K4P");
  });

  it("6: timeouts of 0, JMS without a dead-letter queue, loops without a limit", () => {
    const f = run((s) => {
      adapter(s, "MessageFlow_2").properties.httpRequestTimeout = "0";
      s.adapters?.push({
        id: "MessageFlow_4",
        type: "JMS",
        direction: "sender",
        properties: { useDeadLetterQueue: "0" },
      });
      s.steps?.push({
        id: "CallActivity_6",
        activityType: "ProcessCallElement",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a CPI expression, not a template literal
        loop: { condition: "${property.x} != 'y'" },
      });
      s.steps?.push({ id: "CallActivity_7", activityType: "ProcessCallElement", loop: { maximum: 10 } });
    });
    expect(rules(f)).toEqual([
      "WARN no_timeout adapter:MessageFlow_2",
      "WARN unbounded_retry adapter:MessageFlow_4",
      "WARN unbounded_retry step:CallActivity_6",
    ]);
  });

  it("7: an adapter older than the tenant supports, compared as versions", () => {
    expect(
      rules(
        run((s) => {
          adapter(s, "MessageFlow_2").properties.componentVersion = "1.6";
        }),
      ),
    ).toEqual(["WARN deprecated_adapter adapter:MessageFlow_2"]);
    expect(
      run((s) => {
        adapter(s, "MessageFlow_2").properties.componentVersion = "1.10";
      }),
    ).toEqual([]);
  });

  it("8: risky Groovy, and the look-alikes that aren't", () => {
    const script = (source: string) =>
      run((s) => {
        s.steps?.push({
          id: "CallActivity_8",
          activityType: "Script",
          properties: { script: "Risky.groovy" },
        });
        s.scripts?.push({ path: "src/main/resources/script/Risky.groovy", source });
      });
    expect(rules(script('def r = Eval.me(message.getProperty("rule"))\n'))).toEqual([
      "BLOCK groovy_dynamic_eval script:src/main/resources/script/Risky.groovy:1",
    ]);
    expect(rules(script('"cmd /c dir".execute()\n'))).toEqual([
      "BLOCK groovy_dynamic_eval script:src/main/resources/script/Risky.groovy:1",
    ]);
    expect(rules(script("while (true) {\n  i++\n}\n"))).toEqual([
      "WARN groovy_unbounded_loop script:src/main/resources/script/Risky.groovy:1",
    ]);
    expect(
      rules(
        script(
          'def log = messageLogFactory.getMessageLog(message)\nlog.setStringProperty("Customer", customer.email)\n',
        ),
      ),
    ).toEqual(["WARN groovy_personal_data_log script:src/main/resources/script/Risky.groovy:2"]);
    expect(
      script(
        'def t = xPath.evaluate("sum(//a)", doc)\nwhile (true) {\n  if (i++ > 3) break\n}\nlog.info("Email sent")\n',
      ),
    ).toEqual([]);
  });

  it("9: a parameter without a usable value for the target", () => {
    const f = run((s) => {
      s.adapters?.push({
        id: "MessageFlow_5",
        type: "HTTP",
        direction: "receiver",
        properties: {
          httpAddressWithoutQuery: "{{ArchiveEndpoint}}",
          authenticationMethod: "Basic",
          credentialName: "ARCHIVE",
        },
      });
    });
    expect(rules(f)).toEqual(["BLOCK parameter_missing param:ArchiveEndpoint"]);
    const placeholder = run(undefined, {
      target: { ...PRD, parameters: { ...PRD.parameters, PricingEndpoint: "<https://host:port/x>" } },
    });
    expect(placeholder[0]).toMatchObject({ rule: "parameter_missing", severity: "BLOCK" });
    expect(placeholder[0]?.message).toContain("placeholder");
  });

  it("10: a new or changed mapping no regression case runs", () => {
    const deployed = iflow();
    const changed = (s: IflowSpec) => {
      s.hashes = { "src/main/resources/mapping/PriceList.mmap": "9b81c2d47a3e0f12" };
    };
    expect(rules(run(changed, { deployed }))).toEqual([
      "WARN mapping_without_regression mapping:src/main/resources/mapping/PriceList.mmap",
    ]);
    expect(
      run(changed, {
        deployed,
        regressionCases: [{ name: "EUR", mappings: ["src/main/resources/mapping/PriceList.mmap"] }],
      }),
    ).toEqual([]);
    expect(run(undefined, { deployed })).toEqual([]);
  });

  it("keep one finding per place and a stable fingerprint", () => {
    const qa = {
      ...PRD,
      parameters: { ...PRD.parameters, PricingEndpoint: "https://pricing-qa.kestrel.internal/api/prices" },
    };
    const a = run(undefined, { target: qa });
    const b = run(undefined, { target: qa });
    expect(a.map((f) => f.fingerprint)).toEqual(b.map((f) => f.fingerprint));
    expect(a[0]).toMatchObject({ check: "cpi_rules", object: "IFLW:Pricing_Replication" });
  });
});

describe("the iFlow diff", () => {
  it("names endpoint, step, script, mapping and parameter changes and ignores cosmetics", () => {
    const before = iflow();
    const after = iflow((s) => {
      const p = adapter(s, "MessageFlow_2").properties;
      p.httpAddressWithoutQuery = "{{PricingEndpointV2}}";
      p.Description = "new label";
      s.steps?.push({ id: "CallActivity_9", name: "Map currencies", activityType: "Mapping" });
      (s.scripts?.[0] as { source: string }).source += "\n// tidy\n";
      s.hashes = { "src/main/resources/mapping/PriceList.mmap": "9b81c2d47a3e0f12" };
    });
    const changes = diffIflow(before, after);
    const kinds = changes.map((c) => `${c.kind} ${c.change} ${c.ref}`);
    expect(kinds).toContain("endpoint changed adapter:MessageFlow_2");
    expect(kinds).toContain("step added step:CallActivity_9");
    expect(kinds.some((k) => k.startsWith("script changed"))).toBe(true);
    expect(kinds.some((k) => k.startsWith("mapping changed"))).toBe(true);
    expect(kinds.some((k) => k.startsWith("parameter"))).toBe(true);
    expect(changes.some((c) => c.message.includes("Description"))).toBe(false);
    expect(diffIflow(before, iflow())).toEqual([]);
  });
});

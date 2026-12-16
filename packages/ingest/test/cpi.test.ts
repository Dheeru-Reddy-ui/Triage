import { describe, expect, it } from "vitest";
import { parseArchive, parseIflowXml, parseManifest, parseProperties } from "../src/cpi/iflow";
import { readZip } from "../src/cpi/zip";
import { makeZip } from "./support/fixtures";

const prop = (k: string, v: string) => `<ifl:property><key>${k}</key><value>${v}</value></ifl:property>`;

const BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn2:definitions xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:ifl="http:///com.sap.ifl.model/Ifl.xsd" id="Definitions_1">
  <bpmn2:collaboration id="Collaboration_1" name="Default Collaboration">
    <bpmn2:extensionElements>${prop("log", "All events")}${prop("ServerTrace", "false")}</bpmn2:extensionElements>
    <bpmn2:participant id="Participant_1" ifl:type="EndpointSender" name="Shop"/>
    <bpmn2:participant id="Participant_2" ifl:type="EndpointRecevier" name="S4"/>
    <bpmn2:participant id="Participant_Process_1" ifl:type="IntegrationProcess" name="Integration Process" processRef="Process_1"/>
    <bpmn2:messageFlow id="MessageFlow_1" name="HTTPS" sourceRef="Participant_1" targetRef="StartEvent_1">
      <bpmn2:extensionElements>${prop("ComponentType", "HTTPS")}${prop("Direction", "Sender")}${prop("urlPath", "/orders")}${prop("senderAuthType", "RoleBased")}</bpmn2:extensionElements>
    </bpmn2:messageFlow>
    <bpmn2:messageFlow id="MessageFlow_2" name="HTTP" sourceRef="ServiceTask_1" targetRef="Participant_2">
      <bpmn2:extensionElements>${prop("ComponentType", "HTTP")}${prop("Direction", "Receiver")}${prop("address", "{{S4_URL}}/sap/opu/odata")}${prop("credentialName", "{{S4_CRED}}")}${prop("authenticationMethod", "Basic")}</bpmn2:extensionElements>
    </bpmn2:messageFlow>
  </bpmn2:collaboration>
  <bpmn2:process id="Process_1" name="Integration Process">
    <bpmn2:startEvent id="StartEvent_1" name="Start"/>
    <bpmn2:callActivity id="CallActivity_1" name="Log payload">
      <bpmn2:extensionElements>${prop("activityType", "Script")}${prop("subActivityType", "GroovyScript")}${prop("script", "log.groovy")}</bpmn2:extensionElements>
    </bpmn2:callActivity>
    <bpmn2:serviceTask id="ServiceTask_1" name="Request Reply">
      <bpmn2:extensionElements>${prop("activityType", "ExternalCall")}</bpmn2:extensionElements>
    </bpmn2:serviceTask>
    <bpmn2:subProcess id="SubProcess_1" name="Exception Subprocess">
      <bpmn2:extensionElements>${prop("activityType", "ErrorEventSubProcessTemplate")}</bpmn2:extensionElements>
      <bpmn2:endEvent id="EndEvent_2" name="Error End"/>
    </bpmn2:subProcess>
    <bpmn2:endEvent id="EndEvent_1" name="End"/>
  </bpmn2:process>
</bpmn2:definitions>`;

const MANIFEST =
  "Manifest-Version: 1.0\r\nBundle-SymbolicName: Order_Sync; singleton:=true\r\nBundle-Name: Order Sy\r\n nc\r\nBundle-Version: 1.0.3\r\n";

const IFLOW_FILES = {
  "META-INF/MANIFEST.MF": MANIFEST,
  "metainfo.prop": "description=Sends orders to S/4\n",
  "src/main/resources/parameters.prop": "#Mon Jan 01\nS4_URL=https\\://s4.example.invalid\nS4_CRED=S4_USER\n",
  "src/main/resources/parameters.propdef": "<parameters/>",
  "src/main/resources/scenarioflows/integrationflow/Order_Sync.iflw": BPMN,
  "src/main/resources/script/log.groovy": "def Message processData(Message m) { m }",
  "src/main/resources/mapping/Order.mmap": "<mapping/>",
  "src/main/resources/xsd/Order.xsd": "<schema/>",
  ".project": "<projectDescription/>",
};

describe("zip reader", () => {
  it("reads deflated and stored entries", () => {
    const zip = makeZip({ "a.txt": "alpha".repeat(100), "dir/b.bin": Buffer.from([1, 2, 3]) }, ["dir/b.bin"]);
    const entries = readZip(zip);
    expect(entries.map((e) => [e.name, e.data.length])).toEqual([
      ["a.txt", 500],
      ["dir/b.bin", 3],
    ]);
    expect(entries[0]?.data.toString()).toBe("alpha".repeat(100));
  });

  it("refuses archives over the limits, corrupt ones and non-archives", () => {
    const zip = makeZip({ "big.txt": "x".repeat(10_000), "b.txt": "y".repeat(10_000) });
    expect(() => readZip(zip, { maxEntry: 5000 })).toThrow(/more than 5000/);
    expect(() => readZip(zip, { maxTotal: 15_000 })).toThrow(/expands past/);
    expect(() => readZip(zip, { maxEntries: 1 })).toThrow(/2 entries/);
    expect(() => readZip(Buffer.from("not a zip at all, clearly not"))).toThrow(/not a zip/);
    const broken = Buffer.from(zip);
    broken.writeUInt32LE(0, broken.readUInt32LE(broken.length - 6));
    expect(() => readZip(broken)).toThrow(/central directory/);
  });

  it("rejects an entry that inflates to more than it declares", () => {
    const zip = makeZip({ "a.txt": "a".repeat(1000) });
    // Shrink the declared size in the central directory: the inflate cap trips.
    const cd = zip.readUInt32LE(zip.length - 6);
    zip.writeUInt32LE(10, cd + 24);
    expect(() => readZip(zip)).toThrow();
  });
});

describe("iFlow parsing", () => {
  it("reads .properties and manifests", () => {
    expect(parseProperties("# c\n! c\na=1\nb : two\nc  three\nd=x\\\n  y\ne=\\u0041\\tB\nf\\=g=h\n")).toEqual(
      {
        a: "1",
        b: "two",
        c: "three",
        d: "xy",
        e: "A\tB",
        "f=g": "h",
      },
    );
    expect(parseManifest(MANIFEST)).toEqual({
      "Manifest-Version": "1.0",
      "Bundle-SymbolicName": "Order_Sync; singleton:=true",
      "Bundle-Name": "Order Sync",
      "Bundle-Version": "1.0.3",
    });
  });

  it("models adapters, steps, parameters and security material", () => {
    const m = parseIflowXml(BPMN);
    expect(m.properties).toEqual({ log: "All events", ServerTrace: "false" });
    expect(m.adapters.map((a) => [a.direction, a.type, a.participant, a.address])).toEqual([
      ["sender", "HTTPS", "Shop", "/orders"],
      ["receiver", "HTTP", "S4", "{{S4_URL}}/sap/opu/odata"],
    ]);
    expect(m.steps.map((s) => [s.element, s.name, s.activityType ?? ""])).toEqual([
      ["callActivity", "Log payload", "Script"],
      ["serviceTask", "Request Reply", "ExternalCall"],
      ["startEvent", "Start", ""],
      ["endEvent", "End", ""],
      ["subProcess", "Exception Subprocess", "ErrorEventSubProcessTemplate"],
      ["endEvent", "Error End", ""],
    ]);
    expect(m.parameterRefs).toEqual(["S4_CRED", "S4_URL"]);
    expect(m.securityRefs).toEqual([{ key: "credentialName", name: "{{S4_CRED}}", where: "MessageFlow_2" }]);
  });

  it("reads an iFlow archive, a content package of archives and a value mapping", () => {
    const iflow = makeZip(IFLOW_FILES);
    const direct = parseArchive(iflow, "Order_Sync.zip");
    expect(direct.skipped).toEqual([]);
    const m = direct.iflows[0];
    expect(m).toMatchObject({
      id: "Order_Sync",
      name: "Order Sync",
      version: "1.0.3",
      description: "Sends orders to S/4",
      file: "src/main/resources/scenarioflows/integrationflow/Order_Sync.iflw",
      parameters: { S4_URL: "https://s4.example.invalid", S4_CRED: "S4_USER" },
      mappings: ["src/main/resources/mapping/Order.mmap"],
      resources: ["src/main/resources/xsd/Order.xsd"],
    });
    expect(m?.scripts).toEqual([
      {
        path: "src/main/resources/script/log.groovy",
        language: "groovy",
        source: "def Message processData(Message m) { m }",
      },
    ]);

    const vm = makeZip({
      "META-INF/MANIFEST.MF": "Bundle-SymbolicName: Country_Codes\nBundle-Version: 1.0.0\n",
      "value_mapping.xml": "<vm><group id='1'/><group id='2'/></vm>",
    });
    const pkg = makeZip({
      "1a2b_content": iflow,
      "3c4d_content": vm,
      "5e6f_content": makeZip({ "script.groovy": "x" }),
      "resources.cnt": "eyJyZXNvdXJjZXMiOltdfQ==",
      "contentmetadata.md": "x",
    });
    const nested = parseArchive(pkg, "Package.zip");
    expect(nested.iflows.map((f) => f.id)).toEqual(["Order_Sync"]);
    expect(nested.valueMappings).toEqual([
      { id: "Country_Codes", name: "Country_Codes", version: "1.0.0", groups: 2 },
    ]);
    expect(nested.skipped).toEqual([
      { path: "Package.zip!5e6f_content", reason: "no integration artifact inside" },
    ]);
    expect(parseArchive(Buffer.from("nope, not an archive at all"), "x.zip").skipped[0]?.reason).toMatch(
      /not a zip/,
    );
    expect(parseArchive(makeZip({ "readme.txt": "hi" }), "r.zip").skipped).toEqual([
      { path: "r.zip", reason: "no integration artifact inside" },
    ]);
  });
});

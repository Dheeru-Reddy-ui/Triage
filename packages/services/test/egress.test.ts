import { expect, it } from "vitest";
import { publicAddress } from "../src/webhooks";

it("rejects invalid, loopback, internal, link-local and mapped egress destinations", () => {
  for (const addr of [
    "invalid",
    "0.0.0.0",
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ])
    expect(publicAddress(addr), addr).toBe(false);
  expect(publicAddress("1.1.1.1")).toBe(true);
  expect(publicAddress("2606:4700:4700::1111")).toBe(true);
});

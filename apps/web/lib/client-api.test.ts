import { afterEach, expect, it, vi } from "vitest";
import { api } from "./client-api";

afterEach(() => {
  vi.unstubAllGlobals();
});
it.each(["", '{"changes":[', "<html>gateway error</html>"])(
  "rejects interrupted or invalid success bodies without replaying writes (%s)",
  async (body) => {
    const send = vi.fn().mockResolvedValue(new Response(body));
    vi.stubGlobal("fetch", send);
    await expect(api("/reviews", { method: "POST", body: {} })).rejects.toMatchObject({
      status: 502,
      code: "invalid_response",
    });
    expect(send).toHaveBeenCalledTimes(1);
  },
);
it("retains server failures, no-content responses and valid JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ changes: [] })),
  );
  await expect(api("/changes")).rejects.toMatchObject({ status: 401 });
  expect(await api("/account", { method: "DELETE" })).toBeUndefined();
  expect(await api("/changes")).toEqual({ changes: [] });
});

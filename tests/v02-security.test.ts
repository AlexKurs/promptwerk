import { it, expect } from "vitest";
import { requireLocalRequest, localJson } from "../apps/web/app/api/security";
it("local endpoints reject foreign hosts, origins and cross-site browser requests", async () => {
  const request = (host: string, origin: string, site = "same-origin") =>
    new Request("http://127.0.0.1:3000/api/product", {
      method: "POST",
      headers: { host, origin, "sec-fetch-site": site },
      body: "{}",
    });
  expect(() =>
    requireLocalRequest(request("evil.invalid", "http://evil.invalid"), true),
  ).toThrow();
  expect(() =>
    requireLocalRequest(request("127.0.0.1:3000", "http://evil.invalid"), true),
  ).toThrow();
  expect(() =>
    requireLocalRequest(
      request("127.0.0.1:3000", "http://127.0.0.1:3000", "cross-site"),
      true,
    ),
  ).toThrow();
  expect(() =>
    requireLocalRequest(
      request("127.0.0.1:3000", "http://127.0.0.1:3000"),
      true,
    ),
  ).not.toThrow();
  await expect(
    localJson(request("127.0.0.1:3000", "http://127.0.0.1:3000"), 1),
  ).rejects.toThrow("groß");
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionMatchesAccount, shouldAttachSessionHeader } from "./tellus-auth";
import { runtimeConfig } from "./tellus-runtime-config";

describe("Tellus auth fetch header routing", () => {
  const originalWorldApiBase = runtimeConfig.worldApiBase;
  const originalApiBase = runtimeConfig.apiBase;

  afterEach(() => {
    runtimeConfig.worldApiBase = originalWorldApiBase;
    runtimeConfig.apiBase = originalApiBase;
    vi.unstubAllGlobals();
  });

  it("checks the token identity even before a cross-tab profile update arrives", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key),
    } });
    expect(sessionMatchesAccount()).toBe(true);
    expect(sessionMatchesAccount("first")).toBe(false);
    storage.set("tellus.account", JSON.stringify({ accountId: "first" }));
    storage.set("tellus.session", "tlu1.first.1.4102444800.synthetic");
    expect(sessionMatchesAccount("first")).toBe(true);
    storage.set("tellus.session", "tlu1.second.1.4102444800.synthetic");
    expect(sessionMatchesAccount("first")).toBe(false);
    expect(sessionMatchesAccount()).toBe(false);
    storage.delete("tellus.session");
    expect(sessionMatchesAccount("second")).toBe(false);
  });

  it("keeps public world reads header-free so they do not trigger CORS preflight", () => {
    runtimeConfig.worldApiBase = "https://hyades.gnostr.cloud";
    vi.stubGlobal("window", {
      location: {
        href: "https://tellus.garden/",
        origin: "https://tellus.garden",
      },
    });

    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/state?userId=abc",
      ),
    ).toBe(false);
    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/chunks?cx=0&cz=0&radius=2&userId=abc",
      ),
    ).toBe(false);
    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/chunk/0/0?userId=abc",
      ),
    ).toBe(false);
    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/preview/live?userId=abc",
        "HEAD",
      ),
    ).toBe(false);
  });

  it("keeps sessions on Hyades mutations and account-scoped endpoints", () => {
    runtimeConfig.worldApiBase = "https://hyades.gnostr.cloud";
    vi.stubGlobal("window", {
      location: {
        href: "https://tellus.garden/",
        origin: "https://tellus.garden",
      },
    });

    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/action?userId=abc",
        "POST",
      ),
    ).toBe(true);
    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/world/chunked-64-zzz/agent/status?userId=abc",
      ),
    ).toBe(true);
    expect(
      shouldAttachSessionHeader(
        "https://hyades.gnostr.cloud/api/tellus/worlds/chunked-64-zzz?userId=abc",
        "PATCH",
      ),
    ).toBe(true);
  });

  it("leaves asset proxy and non-Hyades URLs header-free", () => {
    runtimeConfig.worldApiBase = "https://hyades.gnostr.cloud";
    vi.stubGlobal("window", {
      location: {
        href: "https://tellus.garden/",
        origin: "https://tellus.garden",
      },
    });

    expect(
      shouldAttachSessionHeader("https://hyades.gnostr.cloud/api/assets/model/asset-1"),
    ).toBe(false);
    expect(shouldAttachSessionHeader("https://example.com/api/world/main/state")).toBe(false);
  });
});

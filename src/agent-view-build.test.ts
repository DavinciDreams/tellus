import { describe, expect, it } from "vitest";
import { agentViewBuildIsStale, agentViewEntryScript } from "./agent-view-build";

const page = (entry: string) => `<!doctype html><html><head><title>Tellus agent view</title>
<script type="module" crossorigin src="${entry}"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-5A4uR95l.js"></head><body></body></html>`;

describe("agent-view stale-build detection", () => {
  it("reads the module entry script, whichever attribute comes first", () => {
    expect(agentViewEntryScript(page("/assets/agentView-AAA.js"))).toBe("/assets/agentView-AAA.js");
    expect(agentViewEntryScript('<script src="/src/agent-view.ts" type="module"></script>')).toBe("/src/agent-view.ts");
    expect(agentViewEntryScript("<html><body>nothing</body></html>")).toBeNull();
  });

  it("is stale only when the same page names a different entry script", () => {
    expect(agentViewBuildIsStale("/assets/agentView-AAA.js", page("/assets/agentView-AAA.js"))).toBe(false);
    expect(agentViewBuildIsStale("/assets/agentView-AAA.js", page("/assets/agentView-BBB.js"))).toBe(true);
  });

  it("never calls an error page, another page or an unknown boot stale", () => {
    expect(agentViewBuildIsStale("/assets/agentView-AAA.js", "<html><title>502 Bad Gateway</title></html>")).toBe(false);
    expect(agentViewBuildIsStale("/assets/agentView-AAA.js",
      '<html><title>Tellus</title><script type="module" src="/assets/index-ZZZ.js"></script></html>')).toBe(false);
    expect(agentViewBuildIsStale("/assets/agentView-AAA.js", "<title>Tellus agent view</title>")).toBe(false);
    expect(agentViewBuildIsStale(null, page("/assets/agentView-BBB.js"))).toBe(false);
  });
});

// Stale-build detection for the headless agent-view page.
//
// The page is long-lived: Hyades keeps ONE open per world in the browser-driver and reuses it for every
// capture, and the driver only closes a page that has gone unused for a couple of minutes. A world whose
// agents look more often than that would keep running the build it was opened with — across any number of
// Tellus releases. So the page compares the entry script it booted from with the one the server's current
// agent-view.html names, and reloads itself when they differ. (The entry chunk's hashed file name changes
// whenever it or anything it imports changes, so it identifies the whole build.)

const ENTRY_SCRIPT = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/i;
const ENTRY_SCRIPT_SRC_FIRST = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/i;

/** The module entry script an agent-view.html document names, or null when it names none. */
export function agentViewEntryScript(html: string): string | null {
  const match = ENTRY_SCRIPT.exec(html) ?? ENTRY_SCRIPT_SRC_FIRST.exec(html);
  return match ? match[1] : null;
}

/**
 * True when the server now serves a different agent-view build than the one this page booted from.
 * Deliberately conservative — anything that is not clearly "the same page, new build" is NOT stale, so an
 * error page, a proxy interstitial or an SPA fallback can never send the camera into a reload loop.
 */
export function agentViewBuildIsStale(loadedEntry: string | null, latestHtml: string): boolean {
  if (!loadedEntry) return false;
  if (!latestHtml.includes("<title>Tellus agent view</title>")) return false;
  const latestEntry = agentViewEntryScript(latestHtml);
  return latestEntry !== null && latestEntry !== loadedEntry;
}

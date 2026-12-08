import { throwIfAborted } from "../exec.mjs";
import { chromiumRefused, matchesRenderer, createChromiumEngine } from "../cdp-pool.mjs";

async function discoverEndpoints(pid, run) {
  const proc = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], { timeoutMs: 3000 });
  const flag = proc.code === 0 && proc.stdout.match(/(?:^|\s)--remote-debugging-port(?:=|\s+)(\d+)(?:\s|$)/);
  if (!flag) throw chromiumRefused("this app was not started with a renderer debugging port; Computer Use does not enable debugging or open a Node inspector");
  const ports = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeoutMs: 3000 });
  if (ports.aborted) throwIfAborted();
  const result = new Set();
  for (const line of (ports.stdout ?? "").split("\n")) {
    const match = line.match(/^n(127\.0\.0\.1|\[::1\]):(\d+)$/);
    if (match && (+flag[1] === 0 || +flag[1] === +match[2])) result.add(`http://${match[1]}:${match[2]}`);
  }
  if (!result.size) throw chromiumRefused("the bound process has no matching loopback renderer listener");
  if (result.size > 8) throw chromiumRefused("too many renderer listener candidates");
  return [...result];
}

const engine = createChromiumEngine({ discoverEndpoints });

export { matchesRenderer };
export const { chromiumPointer, chromiumInsertText, clearCdpPool, hasCachedNegativeEndpoint } = engine;

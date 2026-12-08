import fs from "node:fs";
import path from "node:path";
import { chromiumRefused, matchesRenderer, createChromiumEngine } from "../cdp-pool.mjs";

function parseDebugPortFlag(cmdline) {
  const m = /(?:^|[\0\s])--remote-debugging-port(?:=|[\0\s]+)(\d+)(?=$|[\0\s])/.exec(String(cmdline ?? ""));
  return m ? Number(m[1]) : null;
}

function readParentPid(procFs, pid) {
  try {
    const raw = procFs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    const ppid = Number(fields[1]);
    return Number.isInteger(ppid) && ppid > 1 ? ppid : null;
  } catch {
    return null;
  }
}

function socketInodesForPid(procFs, pid) {
  const inodes = new Set();
  let entries;
  try { entries = procFs.readdirSync(`/proc/${pid}/fd`); } catch { return inodes; }
  for (const name of entries) {
    try {
      const target = procFs.readlinkSync(path.posix.join(`/proc/${pid}/fd`, name));
      const m = /^socket:\[(\d+)\]$/.exec(target);
      if (m) inodes.add(m[1]);
    } catch {}
  }
  return inodes;
}

function parseProcNetTcp(content, ipv6, inodes, wantedPort, out) {
  for (const line of String(content ?? "").split("\n").slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    if (parts[3] !== "0A") continue;
    if (!inodes.has(parts[9])) continue;
    const [addrHex, portHex] = parts[1].split(":");
    if (!addrHex || !portHex) continue;
    const port = parseInt(portHex, 16);
    if (!Number.isInteger(port) || port <= 0) continue;
    if (wantedPort !== 0 && wantedPort !== port) continue;
    if (!ipv6 && addrHex === "0100007F") {
      out.add(`http://127.0.0.1:${port}`);
    } else if (ipv6 && addrHex === "00000000000000000000000001000000") {
      out.add(`http://[::1]:${port}`);
    } else if (ipv6 && addrHex === "0000000000000000FFFF00000100007F") {
      out.add(`http://127.0.0.1:${port}`);
    }
  }
}

export async function discoverLinuxEndpoints(pid, _run, extra = {}) {
  const procFs = extra?.procFs ?? fs;
  if (!Number.isInteger(pid) || pid <= 0) {
    throw chromiumRefused("no valid process id is available for this window");
  }
  let ownerPid = pid;
  let wantedPort = null;
  for (let hop = 0; hop < 3 && ownerPid; hop++) {
    try {
      const cmdline = procFs.readFileSync(`/proc/${ownerPid}/cmdline`, "utf8");
      const port = parseDebugPortFlag(cmdline);
      if (port !== null) {
        wantedPort = port;
        break;
      }
    } catch {}
    ownerPid = readParentPid(procFs, ownerPid);
  }
  if (wantedPort === null) {
    throw chromiumRefused("this app was not started with a renderer debugging port; Computer Use does not enable debugging or open a Node inspector");
  }
  const inodes = socketInodesForPid(procFs, ownerPid);
  if (ownerPid !== pid) {
    for (const inode of socketInodesForPid(procFs, pid)) inodes.add(inode);
  }
  const result = new Set();
  if (inodes.size > 0) {
    try { parseProcNetTcp(procFs.readFileSync("/proc/net/tcp", "utf8"), false, inodes, wantedPort, result); } catch {}
    try { parseProcNetTcp(procFs.readFileSync("/proc/net/tcp6", "utf8"), true, inodes, wantedPort, result); } catch {}
  }
  if (!result.size) throw chromiumRefused("the bound process has no matching loopback renderer listener");
  if (result.size > 8) throw chromiumRefused("too many renderer listener candidates");
  return [...result];
}

function titleMatchesLinuxWindow(windowTitle, docTitle) {
  if (!windowTitle || !docTitle) return true;
  if (windowTitle === docTitle) return true;
  return windowTitle.startsWith(`${docTitle} - `) || windowTitle.startsWith(`${docTitle} — `);
}

function resolveLinuxScale(box, value) {
  if (!box || !(box.w > 0) || !(value?.w > 0)) return 1;
  if (Math.abs(value.w - box.w) <= 16 && Math.abs(value.h - box.h) <= 64) return 1;
  const dpr = Number(value.dpr) || 1;
  if (dpr > 1 && Math.abs(value.w * dpr - box.w) <= 16 && Math.abs(value.h * dpr - box.h) <= 64) return dpr;
  return null;
}

export function resolveLinuxWebRect(context, value) {
  if (context.web) return context.web;
  const box = context.client ?? context.window;
  if (!box || !value || !(value.iw > 0) || !(value.ih > 0)) return null;
  const scale = resolveLinuxScale(box, value) ?? resolveLinuxScale(context.window, value);
  if (!scale) return null;
  const vw = value.iw * scale;
  const vh = value.ih * scale;
  const offsetX = Math.max(0, Math.round((box.w - vw) / 2));
  const offsetY = Math.max(0, box.h - vh);
  return {
    x: box.x + offsetX,
    y: box.y + offsetY,
    w: vw,
    h: vh,
  };
}

export function matchesLinuxRenderer(context, value, targetType = "page") {
  if (context.web) return matchesRenderer(context, value, targetType);
  if (!value || value.hidden || targetType !== "page" || !(value.iw > 0) || !(value.ih > 0)) return false;
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.w) || !Number.isFinite(value.h)) return false;
  const win = context.window;
  const client = context.client ?? win;
  if (!win || !client) return false;
  const scale = resolveLinuxScale(client, value) ?? resolveLinuxScale(win, value);
  if (!scale) return false;
  const sx = value.x * scale;
  const sy = value.y * scale;
  const originMatches = (Math.abs(sx - win.x) <= 24 && Math.abs(sy - win.y) <= 48)
    || (Math.abs(sx - client.x) <= 24 && Math.abs(sy - client.y) <= 48);
  if (!originMatches) return false;
  if (context.title && value.title && !titleMatchesLinuxWindow(context.title, value.title)) return false;
  return true;
}

const engine = createChromiumEngine({
  discoverEndpoints: discoverLinuxEndpoints,
  matchTarget: matchesLinuxRenderer,
  resolveWebRect: resolveLinuxWebRect,
});

export const {
  chromiumPointer: linuxChromiumPointer,
  chromiumInsertText: linuxChromiumInsertText,
  clearCdpPool: clearLinuxCdpPool,
} = engine;

import { isDeepStrictEqual } from "node:util";

const WRAPPER_ROLES = new Set([
  "AXGroup", "AXSplitGroup", "AXGenericElement", "AXScrollArea", "AXLayoutArea", "AXUnknown",
  "Pane", "Group", "Custom",
]);
const PASSIVE_ACTIONS = new Set(["AXShowMenu", "AXScrollToVisible"]);

export function shortRole(role) {
  const s = String(role || "Element");
  return s.startsWith("AX") && s.length > 2 ? s.slice(2) : s;
}

function cleanInline(value, limit = 80) {
  const s = String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  const clipped = s.length > limit ? `${s.slice(0, Math.max(1, limit - 1))}…` : s;
  return clipped.replace(/"/g, "'");
}

function isPassiveWrapper(el) {
  if (!el || typeof el !== "object") return false;
  if (!WRAPPER_ROLES.has(String(el.role ?? ""))) return false;
  if (el.focused === true) return false;
  for (const k of ["label", "title", "description"]) {
    if (el[k] != null && String(el[k]).trim() !== "") return false;
  }
  if (el.value != null && String(el.value).trim() !== "") return false;
  const actions = Array.isArray(el.actions) ? el.actions : [];
  for (const a of actions) {
    if (!PASSIVE_ACTIONS.has(a)) return false;
  }
  return true;
}

function stripRef(el) {
  if (!el || typeof el !== "object") return el;
  const { ref: _ref, ...rest } = el;
  return rest;
}

export function formatElementLine(el, { rawEl = null, stateId = null, prefix = "-", indent = 0 } = {}) {
  const src = rawEl ?? el;
  const role = shortRole(el.role ?? src.role);
  const label = cleanInline(el.label ?? src.label ?? el.title ?? src.title ?? "", 80);
  const rawVal = el.value !== undefined ? el.value : src.value;
  const valStr = rawVal != null && String(rawVal).trim() !== "" ? cleanInline(String(rawVal), 80) : "";
  const pos = el.position ?? src.position;
  const sz = el.size ?? src.size;
  const hasGeo = Boolean(pos && sz && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(sz.w) && Number.isFinite(sz.h));
  const ref = el.ref ?? (stateId ? `${stateId}:${el.index}` : null);
  const pad = "  ".repeat(Math.max(0, Math.min(indent, 12)));
  let line = `${pad}${prefix} [${el.index}] ${role}`;
  if (label) line += ` "${label}"`;
  if (valStr && valStr !== label) line += ` val="${valStr}"`;
  if (el.focused === true || src.focused === true) line += " (focused)";
  if (el.enabled === false || src.enabled === false) line += " (disabled)";
  if (hasGeo) line += ` (${Math.round(pos.x)},${Math.round(pos.y)} ${Math.round(sz.w)}×${Math.round(sz.h)})`;
  if (ref) line += ` [${ref}]`;
  return line;
}

function pathKey(winIdx, pathArr) {
  return `${winIdx ?? 0}:${JSON.stringify(pathArr)}`;
}

export function formatMarkdownTree(elements, { rawElements = null, stateId = null, collapseWrappers = true } = {}) {
  const list = Array.isArray(elements) ? elements : [];
  const rawByIndex = new Map();
  const rawList = Array.isArray(rawElements) ? rawElements : list;
  for (let i = 0; i < rawList.length; i += 1) {
    const r = rawList[i];
    if (r && typeof r === "object") rawByIndex.set(r.index ?? i, r);
  }
  const kept = collapseWrappers ? list.filter((el) => !isPassiveWrapper(rawByIndex.get(el.index) ?? el)) : list;
  const emittedKeys = new Set();
  for (const el of kept) {
    const raw = rawByIndex.get(el.index) ?? el;
    if (Array.isArray(raw.path)) emittedKeys.add(pathKey(raw.windowIndex, raw.path));
  }
  const lines = [];
  for (const el of kept) {
    const raw = rawByIndex.get(el.index) ?? el;
    let indent = 0;
    if (Array.isArray(raw.path) && raw.path.length > 0) {
      for (let len = 0; len < raw.path.length; len += 1) {
        if (emittedKeys.has(pathKey(raw.windowIndex, raw.path.slice(0, len)))) indent += 1;
      }
    }
    lines.push(formatElementLine(el, { rawEl: raw, stateId, prefix: "-", indent }));
  }
  return { markdown: lines.join("\n"), count: kept.length, collapsed: list.length - kept.length };
}

export function formatMarkdownDiff(prevElements, nextElements, { rawElements = null, stateId = null, collapseWrappers = true } = {}) {
  const rawByIndex = new Map();
  const rawList = Array.isArray(rawElements) ? rawElements : (Array.isArray(nextElements) ? nextElements : []);
  for (let i = 0; i < rawList.length; i += 1) {
    const r = rawList[i];
    if (r && typeof r === "object") rawByIndex.set(r.index ?? i, r);
  }
  const prevList = (Array.isArray(prevElements) ? prevElements : []).filter((el) => !collapseWrappers || !isPassiveWrapper(el));
  const nextList = (Array.isArray(nextElements) ? nextElements : []).filter((el) => !collapseWrappers || !isPassiveWrapper(rawByIndex.get(el.index) ?? el));
  const prevByIndex = new Map(prevList.map((el) => [el.index, el]));
  const nextByIndex = new Map(nextList.map((el) => [el.index, el]));
  const lines = [];
  let added = 0;
  let changed = 0;
  let removed = 0;
  for (const el of nextList) {
    const prev = prevByIndex.get(el.index);
    const raw = rawByIndex.get(el.index) ?? el;
    if (!prev) {
      lines.push(formatElementLine(el, { rawEl: raw, stateId, prefix: "+", indent: 0 }));
      added += 1;
    } else if (!isDeepStrictEqual(stripRef(prev), stripRef(el))) {
      lines.push(formatElementLine(el, { rawEl: raw, stateId, prefix: "~", indent: 0 }));
      changed += 1;
    }
  }
  for (const el of prevList) {
    if (!nextByIndex.has(el.index)) {
      const role = shortRole(el.role);
      const label = cleanInline(el.label ?? el.title ?? "", 80);
      lines.push(`- [${el.index}] ${role}${label ? ` "${label}"` : ""}`);
      removed += 1;
    }
  }
  return {
    diff: lines.join("\n"),
    added,
    changed,
    removed,
    unchanged: nextList.length - added - changed,
  };
}

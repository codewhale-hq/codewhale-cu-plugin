const WRAPPER_ROLES = new Set([
  "AXGroup", "AXSplitGroup", "AXGenericElement", "AXScrollArea", "AXLayoutArea", "AXUnknown",
  "Pane", "Group", "Custom",
]);
const PASSIVE_ACTIONS = new Set(["AXShowMenu", "AXScrollToVisible"]);
const ALT_UI_ACTIONS = new Set(["AXShowAlternateUI", "AXShowDefaultUI"]);

const normRole = (r) => String(r ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
const stripAx = (s) => (s.startsWith("ax") && s.length > 2 ? s.slice(2) : s);

const ROLE_ALIASES = new Map([
  ["button", new Set(["axbutton", "pushbutton", "togglebutton", "button"])],
  ["pushbutton", new Set(["axbutton", "pushbutton", "togglebutton", "button"])],
  ["togglebutton", new Set(["axbutton", "pushbutton", "togglebutton", "button"])],
  ["textfield", new Set(["axtextfield", "axsearchfield", "axsecuretextfield", "text", "entry", "passwordtext", "edit", "textfield"])],
  ["input", new Set(["axtextfield", "axsearchfield", "axsecuretextfield", "text", "entry", "passwordtext", "edit", "textfield"])],
  ["searchfield", new Set(["axtextfield", "axsearchfield", "axsecuretextfield", "text", "entry", "edit", "searchfield"])],
  ["edit", new Set(["axtextfield", "axsearchfield", "axsecuretextfield", "text", "entry", "passwordtext", "edit"])],
  ["entry", new Set(["axtextfield", "axsearchfield", "axsecuretextfield", "text", "entry", "passwordtext", "edit"])],
  ["textarea", new Set(["axtextarea", "document", "textarea"])],
  ["document", new Set(["axtextarea", "document", "textarea"])],
  ["menuitem", new Set(["axmenuitem", "menuitem", "checkmenuitem", "radiomenuitem"])],
  ["popupbutton", new Set(["axpopupbutton", "axmenubutton", "axcombobox", "combobox", "popupbutton", "menubutton"])],
  ["dropdown", new Set(["axpopupbutton", "axmenubutton", "axcombobox", "combobox", "popupbutton", "menubutton"])],
  ["combobox", new Set(["axpopupbutton", "axmenubutton", "axcombobox", "combobox", "popupbutton", "menubutton"])],
  ["link", new Set(["axlink", "link", "hyperlink"])],
  ["hyperlink", new Set(["axlink", "link", "hyperlink"])],
  ["checkbox", new Set(["axcheckbox", "axswitch", "checkbox"])],
  ["radiobutton", new Set(["axradiobutton", "radiobutton"])],
  ["tab", new Set(["axtab", "axradiobutton", "pagetab", "tabitem", "tab"])],
  ["pagetab", new Set(["axtab", "axradiobutton", "pagetab", "tabitem", "tab"])],
  ["tabitem", new Set(["axtab", "axradiobutton", "pagetab", "tabitem", "tab"])],
  ["statictext", new Set(["axstatictext", "label", "text", "statictext"])],
  ["text", new Set(["axstatictext", "label", "text", "statictext"])],
  ["label", new Set(["axstatictext", "label", "text", "statictext"])],
  ["slider", new Set(["axslider", "slider"])],
]);

export function roleMatches(actualRole, wantedRole) {
  if (!wantedRole) return true;
  if (actualRole === wantedRole) return true;
  if (actualRole == null) return false;
  const a = normRole(actualRole);
  const w = normRole(wantedRole);
  if (!w) return true;
  if (a === w) return true;
  const targets = ROLE_ALIASES.get(w) ?? ROLE_ALIASES.get(stripAx(w));
  if (targets && (targets.has(a) || targets.has(stripAx(a)))) return true;
  return stripAx(a) === stripAx(w);
}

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
  for (const k of ["label", "title", "description", "help"]) {
    if (el[k] != null && String(el[k]).trim() !== "") return false;
  }
  if (el.value != null && String(el.value).trim() !== "") return false;
  const actions = Array.isArray(el.actions) ? el.actions : [];
  for (const a of actions) {
    if (!PASSIVE_ACTIONS.has(a)) return false;
  }
  return true;
}

function diffIdentityKey(el, raw) {
  const winIdx = raw?.windowIndex ?? el.windowIndex ?? 0;
  const role = String(el.role ?? raw?.role ?? "");
  const label = cleanInline(el.label ?? raw?.label ?? el.title ?? raw?.title ?? "", 120);
  return { key: `${winIdx}|${role}|${label}`, hasLabel: label.length > 0 };
}

function diffSemanticSignature(el, raw) {
  const actions = Array.isArray(el.actions) ? el.actions : (Array.isArray(raw?.actions) ? raw.actions : []);
  const sig = {
    role: el.role ?? raw?.role ?? null,
    subrole: el.subrole ?? raw?.subrole ?? null,
    label: el.label ?? raw?.label ?? null,
    title: el.title ?? raw?.title ?? null,
    description: el.description ?? raw?.description ?? null,
    identifier: el.identifier ?? raw?.identifier ?? null,
    help: el.help ?? raw?.help ?? null,
    value: el.value !== undefined ? el.value : (raw?.value ?? null),
    focused: Boolean(el.focused === true || raw?.focused === true),
    enabled: el.enabled === false || raw?.enabled === false ? false : true,
    actions,
  };
  return JSON.stringify(sig);
}

export function formatElementLine(el, { rawEl = null, stateId = null, prefix = "-", indent = 0 } = {}) {
  const src = rawEl ?? el;
  const role = shortRole(el.role ?? src.role);
  const label = cleanInline(el.label ?? src.label ?? el.title ?? src.title ?? "", 80);
  const rawVal = el.value !== undefined ? el.value : src.value;
  const valStr = rawVal != null && String(rawVal).trim() !== "" ? cleanInline(String(rawVal), 80) : "";
  const rawId = typeof el.identifier === "string" && el.identifier.trim() !== "" ? el.identifier : src.identifier;
  const idStr = typeof rawId === "string" && rawId.trim() !== "" ? cleanInline(rawId, 48) : "";
  const rawHelp = typeof el.help === "string" && el.help.trim() !== "" ? el.help : src.help;
  const helpStr = typeof rawHelp === "string" && rawHelp.trim() !== "" ? cleanInline(rawHelp, 64) : "";
  const pos = el.position ?? src.position;
  const sz = el.size ?? src.size;
  const hasGeo = Boolean(pos && sz && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(sz.w) && Number.isFinite(sz.h));
  const ref = el.ref ?? (stateId ? `${stateId}:${el.index}` : null);
  const actions = Array.isArray(el.actions) ? el.actions : (Array.isArray(src.actions) ? src.actions : []);
  const altActions = actions.filter((a) => ALT_UI_ACTIONS.has(a));
  const pad = "  ".repeat(Math.max(0, Math.min(indent, 12)));
  let line = `${pad}${prefix} [${el.index}] ${role}`;
  if (label) line += ` "${label}"`;
  if (valStr && valStr !== label) line += ` val="${valStr}"`;
  if (idStr) line += ` id=${idStr}`;
  if (helpStr && helpStr !== label) line += ` help="${helpStr}"`;
  if (el.focused === true || src.focused === true) line += " (focused)";
  if (el.enabled === false || src.enabled === false) line += " (disabled)";
  if (altActions.length) line += ` actions=[${altActions.join(",")}]`;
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

export function formatMarkdownDiff(prevElements, nextElements, { prevRawElements = null, rawElements = null, stateId = null, collapseWrappers = true } = {}) {
  const prevRawByIndex = new Map();
  const prevRawList = Array.isArray(prevRawElements) ? prevRawElements : (Array.isArray(prevElements) ? prevElements : []);
  for (let i = 0; i < prevRawList.length; i += 1) {
    const r = prevRawList[i];
    if (r && typeof r === "object") prevRawByIndex.set(r.index ?? i, r);
  }
  const rawByIndex = new Map();
  const rawList = Array.isArray(rawElements) ? rawElements : (Array.isArray(nextElements) ? nextElements : []);
  for (let i = 0; i < rawList.length; i += 1) {
    const r = rawList[i];
    if (r && typeof r === "object") rawByIndex.set(r.index ?? i, r);
  }
  const prevList = (Array.isArray(prevElements) ? prevElements : []).filter((el) => !collapseWrappers || !isPassiveWrapper(prevRawByIndex.get(el.index) ?? el));
  const nextList = (Array.isArray(nextElements) ? nextElements : []).filter((el) => !collapseWrappers || !isPassiveWrapper(rawByIndex.get(el.index) ?? el));

  const prevMeta = prevList.map((el) => {
    const raw = prevRawByIndex.get(el.index) ?? el;
    const id = diffIdentityKey(el, raw);
    const sig = diffSemanticSignature(el, raw);
    return { el, raw, idKey: id.key, hasLabel: id.hasLabel, fullKey: `${id.key}\0${sig}` };
  });
  const nextMeta = nextList.map((el) => {
    const raw = rawByIndex.get(el.index) ?? el;
    const id = diffIdentityKey(el, raw);
    const sig = diffSemanticSignature(el, raw);
    return { el, raw, idKey: id.key, hasLabel: id.hasLabel, fullKey: `${id.key}\0${sig}` };
  });

  const prevMatched = new Uint8Array(prevMeta.length);
  const nextStatus = new Array(nextMeta.length).fill(null);
  const fullBuckets = new Map();
  for (let i = 0; i < prevMeta.length; i += 1) {
    const k = prevMeta[i].fullKey;
    let arr = fullBuckets.get(k);
    if (!arr) { arr = []; fullBuckets.set(k, arr); }
    arr.push(i);
  }

  const reindexedPairs = [];
  for (let j = 0; j < nextMeta.length; j += 1) {
    const bucket = fullBuckets.get(nextMeta[j].fullKey);
    if (!bucket) continue;
    for (let b = 0; b < bucket.length; b += 1) {
      const pi = bucket[b];
      if (!prevMatched[pi] && prevMeta[pi].el.index === nextMeta[j].el.index) {
        prevMatched[pi] = 1;
        nextStatus[j] = "unchanged";
        break;
      }
    }
  }
  for (let j = 0; j < nextMeta.length; j += 1) {
    if (nextStatus[j]) continue;
    const bucket = fullBuckets.get(nextMeta[j].fullKey);
    if (!bucket) continue;
    for (let b = 0; b < bucket.length; b += 1) {
      const pi = bucket[b];
      if (!prevMatched[pi]) {
        prevMatched[pi] = 1;
        nextStatus[j] = "unchanged";
        reindexedPairs.push(`${prevMeta[pi].el.index}->${nextMeta[j].el.index}`);
        break;
      }
    }
  }

  const idBuckets = new Map();
  for (let i = 0; i < prevMeta.length; i += 1) {
    if (prevMatched[i]) continue;
    const k = prevMeta[i].idKey;
    let arr = idBuckets.get(k);
    if (!arr) { arr = []; idBuckets.set(k, arr); }
    arr.push(i);
  }

  for (let j = 0; j < nextMeta.length; j += 1) {
    if (nextStatus[j]) continue;
    const bucket = idBuckets.get(nextMeta[j].idKey);
    if (!bucket) continue;
    let pick = -1;
    for (let b = 0; b < bucket.length; b += 1) {
      const pi = bucket[b];
      if (!prevMatched[pi] && prevMeta[pi].el.index === nextMeta[j].el.index) { pick = pi; break; }
    }
    if (pick === -1 && nextMeta[j].hasLabel) {
      for (let b = 0; b < bucket.length; b += 1) {
        const pi = bucket[b];
        if (!prevMatched[pi]) { pick = pi; break; }
      }
    }
    if (pick !== -1) {
      prevMatched[pick] = 1;
      nextStatus[j] = "changed";
    }
  }

  const lines = [];
  let added = 0;
  let changed = 0;
  let removed = 0;
  let unchanged = 0;
  for (let j = 0; j < nextMeta.length; j += 1) {
    const st = nextStatus[j];
    const { el, raw } = nextMeta[j];
    if (st === "unchanged") {
      unchanged += 1;
    } else if (st === "changed") {
      lines.push(formatElementLine(el, { rawEl: raw, stateId, prefix: "~", indent: 0 }));
      changed += 1;
    } else {
      lines.push(formatElementLine(el, { rawEl: raw, stateId, prefix: "+", indent: 0 }));
      added += 1;
    }
  }
  const removedIndices = [];
  for (let i = 0; i < prevMeta.length; i += 1) {
    if (prevMatched[i]) continue;
    const { el, raw } = prevMeta[i];
    const role = shortRole(el.role ?? raw?.role);
    const label = cleanInline(el.label ?? raw?.label ?? el.title ?? raw?.title ?? "", 80);
    lines.push(`- [${el.index}] ${role}${label ? ` "${label}"` : ""}`);
    removed += 1;
    removedIndices.push(el.index);
  }
  if (reindexedPairs.length > 0) {
    const sample = reindexedPairs.slice(0, 6).join(", ");
    const suffix = reindexedPairs.length > 6 ? ", …" : "";
    lines.push(`reindexed: ${reindexedPairs.length} unchanged element${reindexedPairs.length === 1 ? "" : "s"} shifted (${sample}${suffix})`);
  }
  return {
    diff: lines.join("\n"),
    added,
    changed,
    removed,
    unchanged,
    reindexed: reindexedPairs.length,
    removedIndices,
  };
}

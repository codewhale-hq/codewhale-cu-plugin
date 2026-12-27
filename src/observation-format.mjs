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

const nameOf = (el) => [el.label, el.title, el.description].map((v) => String(v ?? "").trim()).find(Boolean) ?? "";
const SECRET_ROLE = /secure|password/i;
function ownText(el) {
  if (SECRET_ROLE.test(`${el.role} ${el.subrole ?? ""}`)) return "";
  const value = typeof el.value === "string" ? el.value.trim() : "";
  return el.role === "AXStaticText" || el.role === "Text" ? value || nameOf(el) : nameOf(el) || value;
}
const NAMED_BY_CONTENT = /^(AX(Row|Cell|Button|Link|MenuButton|PopUpButton|CheckBox|RadioButton)|Button|Hyperlink|SplitButton|MenuItem|ListItem|DataItem|TreeItem|TabItem|CheckBox|RadioButton)$/;

export function innerText(elements) {
  const unnamed = new Map();
  const list = Array.isArray(elements) ? elements : [];
  list.forEach((el, i) => {
    if (Array.isArray(el?.path) && NAMED_BY_CONTENT.test(String(el.role ?? "")) && !nameOf(el) && !(typeof el.value === "string" && el.value.trim())) unnamed.set(pathKey(el.windowIndex, el.path), { i, parts: [] });
  });
  if (!unnamed.size) return new Map();
  for (const el of list) {
    if (!Array.isArray(el?.path) || el.role === "AXImage" || el.role === "Image") continue;
    const text = ownText(el);
    if (!text) continue;
    for (let len = 0; len < el.path.length; len += 1) {
      const parent = unnamed.get(pathKey(el.windowIndex, el.path.slice(0, len)));
      if (parent && parent.parts.length < 4 && !parent.parts.includes(text)) parent.parts.push(text);
    }
  }
  return new Map([...unnamed.values()].filter(({ parts }) => parts.length).map(({ i, parts }) => [i, cleanInline(parts.join(" · "), 120)]));
}

export function plainAction(action) {
  return /^Name:([^\n]+)\n/.exec(String(action))?.[1] ?? action;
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

const says = (el, raw, key) => String(el[key] ?? raw[key] ?? "").trim();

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
    text: el.text ?? null,
    hidden_text: el.hidden_text ?? raw?.hidden_text ?? null,
    description: el.description ?? raw?.description ?? null,
    identifier: el.identifier ?? raw?.identifier ?? null,
    help: el.help ?? raw?.help ?? null,
    value: el.value !== undefined ? el.value : (raw?.value ?? null),
    focused: (el.focused ?? raw?.focused) === true,
    enabled: el.enabled === false || raw?.enabled === false ? false : true,
    selected: (el.selected ?? raw?.selected) === true,
    expanded: el.expanded ?? raw?.expanded ?? null,
    checked: el.checked ?? raw?.checked ?? null,
    text_runs: el.text_runs ?? raw?.text_runs ?? null,
    offscreen: (el.offscreen ?? raw?.offscreen) === true,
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
  if (!label && el.text) line += ` text="${cleanInline(el.text, 120)}"`;
  const hidden = cleanInline(el.hidden_text ?? src.hidden_text ?? "", 60);
  if (!label && !el.text && hidden) line += ` out of view: "${hidden}"`;
  if (valStr && valStr !== label) line += ` val="${valStr}"`;
  if (idStr && !(label && idStr.endsWith("…"))) line += ` id=${idStr}`;
  if (helpStr && helpStr !== label && helpStr !== valStr) line += ` help="${helpStr}"`;
  const desc = cleanInline(el.description ?? src.description ?? "", 80);
  if (desc && ![label, valStr, helpStr].includes(desc)) line += ` desc="${desc}"`;
  const checked = el.checked ?? src.checked;
  if (checked != null) line += checked === "mixed" ? " (mixed)" : checked ? " (checked)" : " (unchecked)";
  if (Array.isArray(el.text_runs)) line += " styles=" + JSON.stringify(el.text_runs) + (el.text_runs_truncated ? "…" : "");
  if ((el.focused ?? src.focused) === true) line += " (focused)";
  if (el.enabled === false || src.enabled === false) line += " (disabled)";
  if ((el.selected ?? src.selected) === true) line += " (selected)";
  if (typeof (el.expanded ?? src.expanded) === "boolean") line += (el.expanded ?? src.expanded) ? " (expanded)" : " (collapsed)";
  if ((el.offscreen ?? src.offscreen) === true) line += " (out of view)";
  if (altActions.length) line += ` actions=[${altActions.join(",")}]`;
  if (hasGeo) line += ` (${Math.round(pos.x)},${Math.round(pos.y)} ${Math.round(sz.w)}×${Math.round(sz.h)})`;
  if (ref) line += ` [${ref}]`;
  return line;
}

function pathKey(winIdx, pathArr) {
  return `${winIdx ?? 0}:${JSON.stringify(pathArr)}`;
}

function comparePlace(a, b, windowRank, sheets) {
  const window = (el) => (el.windowIndex === -1 ? Number.MAX_SAFE_INTEGER : windowRank.get(el.windowIndex ?? 0) ?? 0);
  if (window(a) !== window(b)) return window(a) - window(b);
  for (let i = 0; i < Math.min(a.path.length, b.path.length); i += 1) {
    if (a.path[i] === b.path[i]) continue;
    if (sheets.size) {
      const inSheet = (el) => sheets.has(pathKey(el.windowIndex, el.path.slice(0, i + 1)));
      const priority = Number(inSheet(b)) - Number(inSheet(a));
      if (priority) return priority;
    }
    return a.path[i] - b.path[i];
  }
  return a.path.length - b.path.length;
}

export function readingOrder(elements, rawElements, { sheetsFirst = true } = {}) {
  const raw = new Map((rawElements ?? []).map((el, i) => [el?.index ?? i, el]));
  const place = (el) => raw.get(el.index) ?? el;
  if (!elements.every((el) => Array.isArray(place(el).path))) return elements;
  const windowRank = new Map();
  const sheets = new Set();
  for (const el of rawElements ?? elements) {
    if (!windowRank.has(el?.windowIndex ?? 0)) windowRank.set(el?.windowIndex ?? 0, windowRank.size);
    // A sheet or active dialog can block a long list behind it. Keep its
    // controls on the first page without changing native paths or refs.
    if (sheetsFirst && (el?.role === "AXSheet" || el?.active_modal === true) && !el.offscreen && Array.isArray(el.path)) {
      sheets.add(pathKey(el.windowIndex, el.path));
    }
  }
  return [...elements].sort((a, b) => comparePlace(place(a), place(b), windowRank, sheets));
}

export function formatMarkdownTree(elements, { rawElements = null, stateId = null, collapseWrappers = true, presorted = false } = {}) {
  const list = Array.isArray(elements) ? elements : [];
  const rawByIndex = new Map();
  const rawList = Array.isArray(rawElements) ? rawElements : list;
  for (let i = 0; i < rawList.length; i += 1) {
    const r = rawList[i];
    if (r && typeof r === "object") rawByIndex.set(r.index ?? i, r);
  }
  const visible = collapseWrappers ? list.filter((el) => !isPassiveWrapper(rawByIndex.get(el.index) ?? el)) : list;
  const kept = presorted ? visible : readingOrder(visible, rawList);
  const emittedKeys = new Set();
  for (const el of kept) {
    const raw = rawByIndex.get(el.index) ?? el;
    if (Array.isArray(raw.path)) emittedKeys.add(pathKey(raw.windowIndex, raw.path));
  }
  const place = (el) => rawByIndex.get(el.index) ?? el;
  const shownText = new Map(kept.filter((el) => el.text && Array.isArray(place(el).path)).map((el) => [pathKey(place(el).windowIndex, place(el).path), el.text]));
  const covered = new Set();
  for (const el of kept) {
    const raw = place(el);
    const name = cleanInline(el.label ?? raw.label ?? el.text ?? "", 120);
    if (!name || el.role !== "AXButton" || !Array.isArray(raw.path)) continue;
    for (let len = raw.path.length - 1; len >= 0; len -= 1) covered.add(`${pathKey(raw.windowIndex, raw.path.slice(0, len))}|${name}`);
  }
  const blankRow = (el) => {
    const raw = place(el);
    return el.role === "AXRow" && Array.isArray(raw.path) && !el.text && (el.focused ?? raw.focused) !== true
      && !["label", "title", "value", "description", "help", "identifier"].some((k) => String(el[k] ?? raw[k] ?? "").trim() !== "")
      && !parents.has(pathKey(raw.windowIndex, raw.path));
  };
  const parents = new Set();
  for (const raw of rawList) {
    if (!raw || ["AXCell", "AXColumn"].includes(raw.role) || isPassiveWrapper(raw)) continue;
    if (Array.isArray(raw.path)) for (let len = 0; len < raw.path.length; len += 1) parents.add(pathKey(raw.windowIndex, raw.path.slice(0, len)));
  }
  const parentKey = (el) => pathKey(place(el).windowIndex, (place(el).path ?? []).slice(0, -1));
  const lines = [];
  let folded = 0;
  let blanks = [];
  const flushBlanks = () => {
    if (blanks.length > 2) {
      const names = [...new Set(blanks.map((b) => b.name).filter(Boolean))];
      const hidden = names.length
        ? `${blanks.length} rows out of view, find them by name: ${names.slice(0, 40).join(", ")}${names.length > 40 ? ` and ${names.length - 40} more` : ""}`
        : `${blanks.length} rows with no name yet; scroll to them to read their contents`;
      const pad = /^ */.exec(blanks[0].line)[0];
      lines.push(`${pad}- [${blanks[0].index}]…[${blanks.at(-1).index}] ${hidden}`);
      folded += blanks.length - 1;
    } else lines.push(...blanks.map((b) => b.line));
    blanks = [];
  };
  for (const el of kept) {
    if (blanks.length && !(blankRow(el) && blanks[0].parent === parentKey(el))) flushBlanks();
    if (["AXIncrementPage", "AXDecrementPage", "AXIncrementArrow", "AXDecrementArrow"].includes(el.subrole ?? place(el).subrole)) {
      folded += 1;
      continue;
    }
    const raw = rawByIndex.get(el.index) ?? el;
    if (["AXRow", "AXCell"].includes(el.role) && el.text && (el.focused ?? raw.focused) !== true
      && !["label", "value", "help", "identifier"].some((k) => says(el, raw, k)) && (el.enabled ?? raw.enabled) !== false
      && covered.has(`${pathKey(raw.windowIndex, raw.path)}|${cleanInline(el.text, 120)}`)) {
      emittedKeys.delete(pathKey(raw.windowIndex, raw.path));
      folded += 1;
      continue;
    }
    if (el.role === "AXStaticText" && Array.isArray(raw.path) && raw.path.length && (el.focused ?? raw.focused) !== true) {
      const label = says(el, raw, "label");
      const value = says(el, raw, "value");
      const help = says(el, raw, "help");
      const extra = (label && value && label !== value) || (help && help !== (value || label)) || says(el, raw, "identifier");
      const said = extra ? "" : cleanInline(value || label, 120);
      let holder = null;
      for (let len = raw.path.length - 1; len >= 0 && holder === null; len -= 1) holder = shownText.get(pathKey(raw.windowIndex, raw.path.slice(0, len))) ?? null;
      if (said && holder !== null && cleanInline(holder, 120) === said) {
        folded += 1;
        continue;
      }
    }
    const repeated = el.role === "AXCell" && el.text && Array.isArray(raw.path) && shownText.get(pathKey(raw.windowIndex, raw.path.slice(0, -1))) === el.text;
    let indent = 0;
    if (Array.isArray(raw.path) && raw.path.length > 0) {
      for (let len = 0; len < raw.path.length; len += 1) {
        if (emittedKeys.has(pathKey(raw.windowIndex, raw.path.slice(0, len)))) indent += 1;
      }
    }
    const line = formatElementLine(repeated ? { ...el, text: undefined } : el, { rawEl: raw, stateId, prefix: "-", indent });
    if (blankRow(el)) blanks.push({ index: el.index, line, parent: parentKey(el), name: cleanInline(raw.hidden_text ?? "", 60) });
    else lines.push(line);
  }
  flushBlanks();
  return { markdown: lines.join("\n"), count: lines.length, collapsed: list.length - kept.length + folded };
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
    lines.push(`- [${el.index}] ${role}${label ? ` "${label}"` : el.text ? ` text="${cleanInline(el.text, 120)}"` : ""}`);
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

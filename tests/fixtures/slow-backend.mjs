import fs from "node:fs";
import { create as base } from "./fake-backend.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function create() {
  const backend = base();
  const delay = Number(process.env.SLOW_MS || 0);
  for (const name of ["left_click", "focus"]) {
    const original = backend[name].bind(backend);
    backend[name] = async (args) => { if (delay) await sleep(delay); return original(args); };
  }
  const type = backend.type.bind(backend);
  let typed = 0;
  backend.type = async (args) => {
    typed += 1;
    if (typed === Number(process.env.FAIL_TYPE_AT)) throw Object.assign(new Error("window lost keyboard focus"), { code: "window_not_key" });
    return type(args);
  };
  if (process.env.LIVE_FRAME) backend.liveFrame = async () => ({ ok: true, data_url: "data:image/png;base64,AA==" });
  if (process.env.LIVE_RESOLVE) {
    backend.resolve_element = async (args) => {
      const { observation } = JSON.parse(fs.readFileSync(process.env.FAKE_BACKEND_CONTROL, "utf8"));
      const element = observation.elements.find((e) => JSON.stringify(e.path) === JSON.stringify(args.path) && (e.windowIndex ?? 0) === args.windowIndex);
      return element ? { found: true, element } : { found: false, element: null, reason: "not_found" };
    };
  }
  if (process.env.SHOP_PAGE) {
    const note = (method, args) => fs.appendFileSync(process.env.FAKE_BACKEND_CALLS, JSON.stringify({ method, args }) + "\n");
    backend.browser_control = async (args) => { note("browser_control", args); return JSON.parse(fs.readFileSync(process.env.FAKE_BACKEND_CONTROL, "utf8")).page; };
    for (const name of ["browser_click", "browser_type", "browser_key"]) backend[name] = async (args) => { note(name, args); return { action_sent: true }; };
  }
  if (process.env.SCOPE_ROOT) {
    const observe = backend.get_app_state.bind(backend);
    backend.get_app_state = async (args) => {
      const state = await observe(args);
      if (args.root_path?.length > 1) {
        state.elements = state.elements.filter((e) => e.windowIndex === 0 && args.root_path.every((v, i) => e.path[i] === v)).map((e, index) => ({ ...e, index }));
      }
      return state;
    };
  }
  return backend;
}

export default { create };

import fs from "node:fs";
import { create as fake } from "./fake-backend.mjs";

const shown = () => (process.env.FAKE_TITLES ? JSON.parse(fs.readFileSync(process.env.FAKE_TITLES, "utf8")) : ["Quarterly plan", "Budget"]);

export function create(options) {
  const backend = fake(options);
  let rolledBack = 0;
  return {
    ...backend,
    async identify_app(ref, { titled } = {}) {
      if (titled && process.env.FAKE_TITLE_UNREADABLE === "1") throw Object.assign(new Error("not readable"), { code: "app_not_responding" });
      if (ref?.pid === 5151 || /^notes$/i.test(ref?.name ?? "")) return { name: "Notes", pid: 5151, aliases: ["Notes"], titles: shown() };
      if (shown().includes(ref?.name ?? ref?.bundle_id)) return { name: "Notes", pid: 5151, aliases: ["Notes", ref.name ?? ref.bundle_id], titles: shown(), ...(titled ? { program: "Notes", only_a_title: true } : {}) };
      const known = ref?.pid === 4242 || /^(calculator|calculatorapp)$/i.test(ref?.name ?? "");
      return known ? { name: "Calculator", pid: 4242, aliases: ["CalculatorApp", "Windows Calculator"] } : null;
    },
    async identify_window({ window_id } = {}) {
      if (window_id === 3 || (window_id === undefined && process.env.FAKE_NOTHING_IN_FRONT === "1")) return null;
      if (window_id === undefined || window_id === 777777) return { name: "Calculator", pid: 4242, window_id: 777777, aliases: ["Windows Calculator"] };
      return { name: "Notes", pid: 5151, window_id };
    },
    async list_apps() { return { apps: [{ name: "Calculator", pid: 4242, frontmost: true }, { name: "Notes", pid: 5151, frontmost: false }, ...JSON.parse(process.env.FAKE_APPS || "[]")] }; },
    async rollbackBinding() { rolledBack += 1; },
    async get_app_state(args) { return { ...await backend.get_app_state(args), rolled_back: rolledBack }; },
  };
}

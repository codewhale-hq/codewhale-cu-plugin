import { create as fake } from "./fake-backend.mjs";

export function create(options) {
  const backend = fake(options);
  let rolledBack = 0;
  return {
    ...backend,
    async identify_app(ref) {
      const known = ref?.pid === 4242 || /^(calculator|calculatorapp)$/i.test(ref?.name ?? "");
      return known ? { name: "Calculator", pid: 4242, aliases: ["CalculatorApp", "Windows Calculator"] } : null;
    },
    async rollbackBinding() { rolledBack += 1; },
    async get_app_state(args) { return { ...await backend.get_app_state(args), rolled_back: rolledBack }; },
  };
}

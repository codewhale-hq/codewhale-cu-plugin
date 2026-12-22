import { create as fake } from "./fake-backend.mjs";

export function create(options) {
  return { ...fake(options), async resolve_element() { return { found: false, element: null, reason: process.env.FAKE_RESOLVE_REASON }; } };
}

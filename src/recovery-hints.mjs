const NO_NEXT_CALL_CODES = new Set([
  "control_stopped",
  "session_paused",
  "sharing_stopped",
  "screen_locked",
  "app_denied",
  "foreground_denied",
  "protected_application",
  "confirmation_required",
  "consent_required",
  "consent_pending",
  "consent_needs_user",
  "not_granted",
  "script_disabled",
  "host_key_untrusted",
  "value_not_verified",
]);

function pickAppRef(context) {
  const ref = context?.app_ref;
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return null;
  const out = {};
  if (Number.isInteger(ref.pid) && ref.pid > 0) out.pid = ref.pid;
  if (typeof ref.bundle_id === "string" && ref.bundle_id.trim()) out.bundle_id = ref.bundle_id.trim();
  if (typeof ref.name === "string" && ref.name.trim()) out.name = ref.name.trim();
  return Object.keys(out).length ? out : null;
}

function observeCall(appRef, extra = {}) {
  return {
    tool: "get_app_state",
    arguments: {
      interactive: true,
      format: "markdown",
      ...(appRef ? { app_ref: appRef } : {}),
      ...extra,
    },
  };
}

export function recoveryHint(code, context = {}) {
  if (typeof code !== "string" || !code) return null;
  const appRef = pickAppRef(context);
  const unsafeToSuggest = context?.outcome_unknown === true
    || context?.action_sent === true
    || context?.request_dispatched === true
    || NO_NEXT_CALL_CODES.has(code);

  let entry = null;
  switch (code) {
    case "bad_args":
      if (context.tool !== "run_actions" || context.plan_valid !== false || unsafeToSuggest
          || context.attempted_steps !== 0 || context.action_sent !== false || context.outcome_unknown !== false) return null;
      return { hint: "No step ran. Use tool with args or a single shorthand. A click needs a target or find. Key and type need text. If the error repeats, use individual granted tools and verify the result." };
    case "element_stale":
      entry = {
        hint: "Re-observe the app to mint fresh element refs before acting again.",
        next_call: observeCall(appRef),
      };
      break;
    case "element_not_found":
      entry = {
        hint: "Observe current controls in markdown (interactive:true) or pass include_screenshot:true to inspect the UI.",
        next_call: observeCall(appRef),
      };
      break;
    case "element_ambiguous":
      entry = {
        hint: "Narrow the selector with role, exact:true, nth, or root_ref from a fresh observation.",
        next_call: observeCall(appRef),
      };
      break;
    case "observation_incomplete":
      entry = {
        hint: "Tree was truncated; narrow with query, role, or root_ref, or inspect with include_screenshot:true.",
        next_call: observeCall(appRef, { include_screenshot: true }),
      };
      break;
    case "no_state":
    case "state_expired":
      entry = {
        hint: "Call get_app_state first to obtain fresh element refs for this app.",
        next_call: observeCall(appRef),
      };
      break;
    case "state_wrong_computer":
      entry = {
        hint: "Observe the active computer before referencing its elements.",
        next_call: observeCall(null),
      };
      break;
    case "no_raster":
    case "raster_stale":
      if (context.textOnly) {
        entry = {
          hint: 'Use a live element ref or {type:"coordinate",x,y,space:"screen"} for accessibility points. For drag, supply both from_target and to.',
          next_call: observeCall(appRef?.name ? { name: appRef.name } : null),
        };
        break;
      }
      entry = {
        hint: "Take a fresh screenshot before clicking raster coordinates; keep the returned raster_id.",
        next_call: { tool: "screenshot", arguments: appRef ? { app_ref: appRef } : {} },
      };
      break;
    case "target_outside_raster":
    case "raster_geometry_unavailable":
      entry = {
        hint: "Capture a fresh screenshot and click inside its pixel bounds, or target an element ref from get_app_state.",
        next_call: { tool: "screenshot", arguments: appRef ? { app_ref: appRef } : {} },
      };
      break;
    case "app_not_found":
      entry = {
        hint: "List running and installed apps to find the exact name, bundle_id, or pid.",
        next_call: { tool: "list_apps", arguments: { installed: true } },
      };
      break;
    case "app_not_bound":
    case "app_required":
      entry = {
        hint: "Bind a target application with open_application or list running apps first.",
        next_call: { tool: "list_apps", arguments: {} },
      };
      break;
    case "element_no_geometry":
      entry = {
        hint: context.canScroll ? "Scroll the control into view before using a pointer." : "The control needs a visible position for pointer input.",
        next_call: observeCall(appRef?.name ? { name: appRef.name } : appRef),
      };
      break;
    case "degenerate_frame":
      entry = {
        hint: "Target control is hidden or zero-sized; scroll it into view and re-observe before clicking.",
        next_call: observeCall(appRef),
      };
      break;
    case "modal_sheet_blocking":
    case "window_blocked_by_modal_sheet":
      entry = {
        hint: "A modal sheet or dialog blocks this window; observe and dismiss or complete the modal first.",
        next_call: observeCall(appRef),
      };
      break;
    case "background_action_unavailable":
    case "bg_dispatch_unavailable":
    case "background_scroll_unavailable":
      entry = {
        hint: "Background accessibility action is unavailable here; re-observe with include_screenshot:true to pick a clickable control or coordinate.",
        next_call: observeCall(appRef, { include_screenshot: true }),
      };
      break;
    case "editor_focus_unconfirmed":
      entry = {
        hint: "Check the current editor and its contents before continuing. Do not repeat text that already arrived.",
        next_call: observeCall(appRef, { include_screenshot: true }),
      };
      break;
    case "focus_required":
    case "text_focus_unconfirmed":
    case "not_text_control":
      entry = {
        hint: "Click or focus an editable text field before typing; inspect interactive controls first.",
        next_call: observeCall(appRef),
      };
      break;
    case "window_minimized":
      entry = {
        hint: "The window is minimized: act on it by element ref or key, not by coordinate.",
        next_call: observeCall(appRef),
      };
      break;
    case "window_not_capturable":
    case "window_off_space":
      entry = {
        hint: "List the app's current windows and pass an explicit window_id.",
        next_call: { tool: "list_windows", arguments: appRef ? { app_ref: appRef } : {} },
      };
      break;
    case "condition_not_met":
      entry = {
        hint: "Expected UI condition was not met; observe the current state before deciding the next step.",
        next_call: observeCall(appRef),
      };
      break;
    case "value_not_verified":
      entry = {
        hint: "Readback did not confirm the written value; observe the control and do not replay sent input.",
      };
      break;
    case "caller_timeout":
    case "batch_timeout":
    case "script_timeout":
      entry = {
        hint: "Execution timed out; observe the app to verify which steps completed before continuing.",
        next_call: observeCall(appRef),
      };
      break;
    case "chromium_pointer_unavailable":
      entry = {
        hint: "CDP pointer routing is unavailable for this window; observe controls or use accessibility / window-routed input.",
        next_call: observeCall(appRef),
      };
      break;
    case "computer_not_found":
      entry = {
        hint: "List registered computers to see valid computer ids.",
        next_call: { tool: "computer", arguments: { action: "list" } },
      };
      break;
    case "not_a_text_field":
      entry = {
        hint: "Click a text field or pass its element as target, then type again. To press the focused control, click it instead.",
        next_call: observeCall(appRef),
      };
      break;
    case "point_covered":
      entry = {
        hint: "Another window stays on top of this point: use perform_action on the control's element ref, or ask the person to move that window.",
        next_call: observeCall(appRef),
      };
      break;
    case "point_off_window":
      entry = {
        hint: "The window moved or changed size: take a fresh screenshot and use its pixels.",
        next_call: { tool: "screenshot", arguments: appRef ? { app_ref: appRef } : {} },
      };
      break;
    case "app_not_responding":
      entry = {
        hint: "This app is frozen. Other apps still work; observe it again after it recovers.",
        next_call: observeCall(appRef),
      };
      break;
    case "option_not_found":
    case "dialog_open":
      entry = {
        hint: "Observe the app to see the choices or the dialog that is open now.",
        next_call: observeCall(appRef),
      };
      break;
    case "elevated_window":
      entry = { hint: "Windows blocks input to apps running as administrator. Ask the person to do this step." };
      break;
    case "input_interrupted":
      entry = { hint: "Another window came to the front partway. Read the field to see what arrived; do not send it all again." };
      break;
    case "foreground_refused":
      entry = {
        hint: "Windows kept this app in the background and nothing was sent: use element refs, or try again when the person is not typing.",
        next_call: observeCall(appRef),
      };
      break;
    case "observation_required":
      entry = {
        hint: "Observe the target application before sending input.",
        next_call: observeCall(appRef),
      };
      break;
    default:
      return null;
  }

  if (unsafeToSuggest || !entry.next_call) {
    return { hint: entry.hint };
  }
  return entry;
}

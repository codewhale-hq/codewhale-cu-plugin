"""Trusted adapter interface and redacted trial records."""
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

from .relay import REPLY_MS
from .stage import PINS, home
from .tasks import finish, preflight, prepare, task
from .vm import TOOLS, UnsentTimeout, boot, materialize

BUDGET = {"calls": 15, "turns": 15, "seconds": 195}
GUI_INPUTS = ("/usr/lib/libreoffice/program/soffice.bin:/usr/bin/evince:/usr/bin/vlc:"
              "/usr/bin/gimp-2.10:/usr/bin/gedit:/usr/bin/nautilus")
NATIVE_ERRORS = {"input_outcome_unknown", "focus_failed", "perform_action_failed",
                 "select_text_failed", "observe_failed", "atspi_unavailable"}


class Expired(BaseException):
    """An external stop is never an adapter decision."""


class AdapterExited(BaseException):
    """Interrupt a pending guest call if the adapter disappears."""


def _expire(*_):
    raise Expired()


def _write(fp, data):
    fp.write(json.dumps(data, separators=(",", ":")) + "\n")
    fp.flush()


def _repeats(step):
    if not isinstance(step, dict):
        return 0
    key = step.get("arguments", step.get("args")) if step.get("tool") == "key" else step.get("key")
    n = key.get("repeat") if isinstance(key, dict) else None
    return int(type(n) is int and n > 1)


def _forward(vm, index, action, trace, deadline, proc):
    name = action["name"]
    args = action.get("arguments", {})
    steps = args.get("steps") if name == "run_actions" else None
    start = time.monotonic()
    remaining = max(0, int((deadline - start) * 1000))
    _write(trace, {"id": index, "event": "request", "tool": name if name in TOOLS else "unavailable",
                   "time": time.time(), "remaining_ms": remaining,
                   "steps": len(steps) if isinstance(steps, list) else 1,
                   "repeat_requests": sum(map(_repeats, steps)) if isinstance(steps, list)
                   else _repeats({"tool": name, "arguments": args})})
    receipt = {"id": index, "event": "unsent", "action_sent": False, "outcome_unknown": False}

    def check_adapter(*_):
        if proc.poll() is not None:
            raise AdapterExited()

    try:
        if remaining <= REPLY_MS:
            raise UnsentTimeout()
        if name not in TOOLS or (name == "get_app_state" and args.get("include_screenshot") is True):
            receipt["reason"] = "adapter_restriction"
            return {"ok": False, "action_sent": False, "error": {"code": "adapter_restriction",
                    "message": "Only the supplied text-only tools are available."}}
        previous = signal.signal(signal.SIGCHLD, check_adapter)
        try:
            check_adapter()
            receipt = {"id": index, "event": "unknown", "outcome_unknown": True, "action_sent": None}
            reply = vm.rpc("tools/call", {"name": name, "arguments": args}, deadline)
        finally:
            signal.signal(signal.SIGCHLD, previous)
        parts = reply["content"]
        if not all(p["type"] == "text" for p in parts):
            raise ValueError("Expected accessibility-only output")
        body = json.loads(parts[0]["text"])
        if type(body.get("ok")) is not bool:
            raise ValueError("Missing tool status")
        code = (body.get("error") or {}).get("code")
        receipt = {"id": index, "event": "reply", "ok": body["ok"], "cu_ms": reply.get("_cu_ms"),
                   "batch_timeout": code == "batch_timeout"}
        if code in NATIVE_ERRORS:
            receipt["reason"] = "native_error"
        elif code in ("caller_timeout", "batch_timeout", "input_not_allowed", "input_owner_unknown", "not_granted"):
            receipt["reason"] = code
        for key in ("attempted_steps", "completed_steps", "action_sent", "outcome_unknown"):
            if key in body and type(body[key]) in (int, bool, type(None)):
                receipt[key] = body[key]
        if code == "input_outcome_unknown":
            receipt["outcome_unknown"] = True
        return body
    except UnsentTimeout:
        receipt.update(event="unsent", reason="caller_timeout", action_sent=False, outcome_unknown=False)
        raise Expired()
    finally:
        receipt["ms"] = round((time.monotonic() - start) * 1000, 1)
        _write(trace, receipt)


def _summary(events, mode, seconds):
    replies = [e for e in events if e["event"] in ("unknown", "reply")]
    inside = sum(e["ms"] for e in replies)
    denied = sum(e.get("reason") == "input_not_allowed" for e in events)
    unknown = sum(e.get("reason") == "input_owner_unknown" or bool(e.get("outcome_unknown")) for e in events)
    status = "denied" if denied else "unknown" if unknown else "clear"
    return {
        "policy": {"mode": mode, "status": status if mode == "gui_only" else "unaudited",
                   "denied": denied, "unknown": unknown},
        "restrictions": sum(e.get("reason") in ("adapter_restriction", "not_granted") for e in events),
        "caller_timeouts": sum(e.get("reason") == "caller_timeout" for e in events),
        "batch_timeouts": sum(e.get("reason") == "batch_timeout" for e in events),
        "native_errors": sum(e.get("reason") == "native_error" for e in replies),
        "tool_errors": sum(e.get("ok") is False and "reason" not in e for e in replies),
        "missing_replies": sum(e["event"] == "unknown" for e in replies),
        "inside_calls_ms": round(inside, 1),
        "outside_calls_ms": max(0, round(seconds * 1000 - inside, 1)),
        "cu_reply_ms": round(sum(e.get("cu_ms") or 0 for e in replies), 1),
    }


def _stop_adapter(proc):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            pass
        except PermissionError:
            # macOS can return EPERM while the adapter is exiting. Only
            # accept that case if the child actually exits and is reaped.
            proc.wait(timeout=3)
            return
        try:
            proc.wait(timeout=3)
            return
        except subprocess.TimeoutExpired:
            if sig == signal.SIGKILL:
                raise


def interact(vm, agent, model, instruction, schemas, dest, budget=BUDGET, mode="unrestricted"):
    """The adapter receives one line per turn. A batch counts as one call."""
    started = time.monotonic()
    deadline = started + budget["seconds"]
    count = 0
    with tempfile.TemporaryDirectory(dir=dest) as scratch, (dest / "events.jsonl").open("x") as trace:
        proc = subprocess.Popen([str(agent)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                                cwd=scratch, start_new_session=True)
        phase = "adapter"
        previous = signal.signal(signal.SIGALRM, _expire)
        try:
            signal.setitimer(signal.ITIMER_REAL, max(0.000001, deadline - time.monotonic()))
            _write(proc.stdin, {"model": model, "instruction": instruction, "tools": schemas,
                                "budget": budget, "interaction_mode": mode})
            while True:
                action = json.loads(proc.stdout.readline(128_000))
                if "finish" in action:
                    if action == {"finish": "PROVIDER_ERROR"}:
                        outcome = "provider_error"
                        break
                    if action.get("forced_max_steps"):
                        outcome = "call_limit"
                        break
                    if (set(action) != {"finish", "model"} or action["finish"] not in ("DONE", "FAIL")
                            or action["model"] != model):
                        raise ValueError("Missing terminal decision or model mismatch")
                    outcome = action["finish"]
                    break
                if count >= min(budget["calls"], budget["turns"]):
                    outcome = "call_limit"
                    break
                if (set(action) - {"name", "arguments"} or not isinstance(action["name"], str)
                        or not isinstance(action.get("arguments", {}), dict)):
                    raise ValueError("Invalid action")
                count += 1
                phase = "relay"
                result = _forward(vm, count, action, trace, deadline, proc)
                phase = "adapter"
                try:
                    _write(proc.stdin, result)
                except (OSError, Expired):
                    _write(trace, {"event": "delivery_failed", "id": count})
                    raise
                if (result.get("error") or {}).get("code") == "caller_timeout":
                    raise Expired()
        except Expired:
            outcome = "timeout"
        except AdapterExited:
            outcome = "adapter_error"
        except Exception:
            outcome = phase + "_error"
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, previous)
            seconds = round(time.monotonic() - started, 3)
            _stop_adapter(proc)
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass
            proc.stdout.close()
    events = [json.loads(line) for line in (dest / "events.jsonl").read_text().splitlines()]
    return {"outcome": outcome, "seconds": seconds, "calls": count,
            **_summary(events, mode, seconds),
            "model_confirmed": outcome in ("DONE", "FAIL")}


def trial(key, dest, agent, model, work, executables=""):
    dest.mkdir()
    mode = "gui_only" if executables else "unrestricted"
    record = {"task": key, "interaction_mode": mode}
    phase = "setup"
    try:
        with boot(work) as vm:
            record["packages"] = vm.versions()
            prepare(key, vm)
            info, schemas = vm.connect(executables)
            phase = "adapter"
            record["server"] = {k: info.get(k) for k in ("name", "version")}
            try:
                record.update(interact(vm, agent, model, task(key)["instruction"], schemas, dest, mode=mode))
                phase = "shutdown"
            finally:
                # Stop pending input before running evaluator actions.
                vm.rpc("close")
            phase = "evaluation"
            record["grade"] = finish(key, dest, vm, record["outcome"] == "FAIL", record.get("policy"))
    except Exception as exc:
        record.setdefault("outcome", phase + "_error")
        record["error"] = {"phase": phase, "type": type(exc).__name__}
    (dest / "trial.json").write_text(json.dumps(record, indent=2))
    return record


def run(keys, dest, agent, model, executables=None):
    # Refuse accidental resumption. A retry requires a fresh output directory.
    paths = [] if executables is None else executables.split(":")
    if any(not Path(path).is_absolute() or ".." in Path(path).parts for path in paths):
        raise ValueError("Expected colon-separated absolute guest executable paths")
    selected = [preflight(key) for key in keys]
    if len(set(keys)) != len(keys) or not agent.is_file() or not os.access(agent, os.X_OK):
        raise ValueError("Expected unique tasks and an executable adapter")
    dest.mkdir(parents=True)
    with tempfile.TemporaryDirectory(dir=home()) as tmp:
        work = Path(tmp)
        plan = {**materialize(work), "tasks": selected, "model": model,
                "osworld": PINS["osworld"], "budget": BUDGET,
                "interaction_mode": "gui_only" if paths else "unrestricted", "input_executables": paths}
        (dest / "plan.json").write_text(json.dumps(plan, indent=2))
        for key in keys:
            print(json.dumps(trial(key, dest / key, agent.resolve(), model, work, executables or "")), flush=True)

"""Trusted adapter interface and redacted trial records."""
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

from .stage import PINS, home
from .tasks import finish, preflight, prepare, task
from .vm import TOOLS, boot, materialize

BUDGET = {"calls": 15, "turns": 15, "seconds": 195}


class Expired(BaseException):
    """An external stop is never an adapter decision."""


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


def _forward(vm, index, action, trace):
    name = action["name"]
    args = action.get("arguments", {})
    if set(action) - {"name", "arguments"} or name not in TOOLS or not isinstance(args, dict):
        raise ValueError("Invalid action")
    steps = args.get("steps") if name == "run_actions" else None
    start = time.monotonic()
    _write(trace, {"id": index, "event": "request", "tool": name, "time": time.time(),
                   "steps": len(steps) if isinstance(steps, list) else 1,
                   "repeat_requests": sum(map(_repeats, steps)) if isinstance(steps, list)
                   else _repeats({"tool": name, "arguments": args})})
    receipt = {"id": index, "event": "unknown"}
    try:
        reply = vm.rpc("tools/call", {"name": name, "arguments": args})
        parts = reply["content"]
        if not all(p["type"] == "text" for p in parts):
            raise ValueError("Expected accessibility-only output")
        body = json.loads(parts[0]["text"])
        if type(body.get("ok")) is not bool:
            raise ValueError("Missing tool status")
        receipt.update(event="reply", ok=body["ok"], batch_timeout=(body.get("error") or {}).get("code") == "batch_timeout")
        for key in ("completed_steps", "action_sent", "outcome_unknown"):
            if type(body.get(key)) in (int, bool):
                receipt[key] = body[key]
        return body
    finally:
        receipt["ms"] = round((time.monotonic() - start) * 1000, 1)
        _write(trace, receipt)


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


def interact(vm, agent, model, instruction, schemas, dest, budget=BUDGET):
    """The adapter receives one line per turn. A batch counts as one call."""
    started = time.monotonic()
    count = 0
    with tempfile.TemporaryDirectory(dir=dest) as scratch, (dest / "events.jsonl").open("x") as trace:
        proc = subprocess.Popen([str(agent)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                                cwd=scratch, start_new_session=True)
        phase = "agent"
        previous = signal.signal(signal.SIGALRM, _expire)
        try:
            signal.setitimer(signal.ITIMER_REAL, budget["seconds"])
            _write(proc.stdin, {"model": model, "instruction": instruction, "tools": schemas,
                                "budget": budget})
            while True:
                action = json.loads(proc.stdout.readline(128_000))
                if "finish" in action:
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
                count += 1
                phase = "relay"
                result = _forward(vm, count, action, trace)
                phase = "agent"
                _write(proc.stdin, result)
        except Expired:
            outcome = "timeout"
        except Exception:
            outcome = phase + "_error"
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, previous)
            seconds = round(time.monotonic() - started, 3)
            _stop_adapter(proc)
            proc.stdin.close()
            proc.stdout.close()
    return {"outcome": outcome, "seconds": seconds, "calls": count,
            "model_confirmed": outcome in ("DONE", "FAIL")}


def trial(key, dest, agent, model, work):
    dest.mkdir()
    record = {"task": key}
    phase = "setup"
    try:
        with boot(work) as vm:
            record["packages"] = vm.versions()
            prepare(key, vm)
            info, schemas = vm.connect()
            phase = "agent"
            record["server"] = {k: info.get(k) for k in ("name", "version")}
            record.update(interact(vm, agent, model, task(key)["instruction"], schemas, dest))
            phase = "evaluation"
            # Drain any in-flight key sequence before running evaluator actions.
            vm.rpc("close")
            record["grade"] = finish(key, dest, vm, record["outcome"] == "FAIL")
    except Exception as exc:
        record.setdefault("outcome", phase + "_error")
        record["error"] = {"phase": phase, "type": type(exc).__name__}
    (dest / "trial.json").write_text(json.dumps(record, indent=2))
    return record


def run(keys, dest, agent, model):
    # Refuse accidental resumption. A retry requires a fresh output directory.
    selected = [preflight(key) for key in keys]
    if len(set(keys)) != len(keys) or not agent.is_file() or not os.access(agent, os.X_OK):
        raise ValueError("Expected unique tasks and an executable adapter")
    dest.mkdir(parents=True)
    with tempfile.TemporaryDirectory(dir=home()) as tmp:
        work = Path(tmp)
        plan = {**materialize(work), "tasks": selected, "model": model,
                "osworld": PINS["osworld"], "budget": BUDGET}
        (dest / "plan.json").write_text(json.dumps(plan, indent=2))
        for key in keys:
            print(json.dumps(trial(key, dest / key, agent.resolve(), model, work)), flush=True)

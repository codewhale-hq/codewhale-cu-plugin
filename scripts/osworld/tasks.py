"""Pinned setup, postconfig, result collection and offline evaluation."""
import hashlib
import json
from pathlib import Path
import re
import time

from .metrics import aggregate, evaluate, metrics
from .stage import PINS, fixture, source, verify

KEYS = tuple(PINS["tasks"])
GIMP_QUIT = "desktop_env/controllers/quit_gimp.py"
VLC_PATH = "/home/user/.config/vlc/vlcrc"


def task(key):
    path = PINS["tasks"][key]
    return json.loads(source(path))


def _list(value):
    return value if isinstance(value, list) else [value]


def _checks(ev):
    if ev["func"] == "infeasible":
        ev = ev["guard"]
    names = _list(ev["func"])
    options = ev.get("options", [{} for _ in names])
    return zip(names, _list(ev["result"]), _list(ev["expected"]), _list(options), strict=True)


def preflight(key):
    """Prove the task, metric definitions and fixtures are usable before billing a turn."""
    job = task(key)
    path = Path(PINS["tasks"][key])
    roster = json.loads(source("evaluation_examples/test_all.json"))
    if job["id"] != path.stem or job["id"] not in roster[path.parent.name]:
        raise ValueError(f"Task mismatch for {key}")
    for src in ("desktop_env/desktop_env.py", "desktop_env/controllers/setup.py", GIMP_QUIT):
        source(src)
    links = {item["url"] for step in job["config"] if step["type"] == "download"
             for item in step["parameters"]["files"]}
    for name, _, expected, _ in _checks(job["evaluator"]):
        if name not in metrics():
            raise ValueError(f"Unloaded evaluator {name}")
        if expected["type"] == "cloud_file":
            links.add(expected["path"])
    return {"key": key, "id": job["id"], "revision": PINS["osworld"],
            "source_sha256": PINS["sources"][str(path)], "cache": PINS["cache"],
            "fixtures": {fixture(url).name: PINS["fixtures"][url]["sha256"]
                         for url in sorted(links)}}


def _execute(vm, command, shell=False, *, setup=True):
    reply = vm.post("/setup/execute" if setup else "/execute",
                 json={"command": command, "shell": shell}, timeout=150).json()
    if reply.get("status") == "error" or reply.get("returncode") != 0:
        raise RuntimeError(f"Guest command failed ({reply.get('returncode')}): "
                           f"{reply.get('error', '')[-250:]}")
    return reply["output"]


def _window(vm, pattern, *, closed=False):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        try:
            listing = vm.run("wmctrl", "-lx", timeout=8)
        except RuntimeError as exc:
            # A window can disappear between WM enumeration and X_GetProperty.
            if "BadWindow" not in str(exc):
                raise
            time.sleep(0.2)
            continue
        if bool(re.search(pattern, listing, re.I)) != closed:
            return
        time.sleep(0.4)
    raise RuntimeError("Expected window state unavailable during setup")


def _launch(vm, params):
    command = params["command"]
    if params.get("shell"):
        # The two VLC launches use the upstream require_a11y_tree option.
        if not command.startswith(("VLC_VERBOSE=-1 vlc ", "vlc ")):
            raise ValueError("Unrecognized shell launch")
        command = "QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 " + command
    reply = vm.post("/setup/launch", json={**params, "command": command})
    if reply.text.lstrip().startswith("{") and reply.json().get("status") == "error":
        raise RuntimeError("Guest application failed to launch")
    if command == ["pkill", "vlc"]:
        _window(vm, r"\bvlc\b", closed=True)
    elif isinstance(command, str):
        _window(vm, r"\bvlc\b")
    elif command[0] == "gimp":
        _window(vm, r"dog_with_background|gimp\.Gimp.*(?:Convert to RGB Working Space|GNU Image Manipulation Program)")
    elif command[0] == "libreoffice":
        _window(vm, "impress")


def _step(vm, step):
    kind, p = step["type"], step["parameters"]
    if kind == "download":
        for item in p["files"]:
            local = fixture(item["url"])
            vm.upload(local, item["path"])
            if vm.download(item["path"]) != local.read_bytes():
                raise RuntimeError("Guest upload did not match the staged input")
    elif kind == "open":
        vm.post("/setup/open_file", json=p, timeout=180)
        path = Path(p["path"])
        pattern = re.escape(path.name)
        if path.suffix == ".pdf":
            pattern += r"|evince|document viewer|libreoffice-draw"
        _window(vm, pattern)
    elif kind == "sleep":
        time.sleep(p["seconds"])
    elif kind == "execute":
        command = p["command"]
        if isinstance(command, list):
            command = [s.replace("{SCREEN_WIDTH_HALF}", "960").replace(
                "{SCREEN_HEIGHT_HALF}", "540") for s in command]
        _execute(vm, command, p.get("shell", False))
    elif kind == "launch":
        _launch(vm, p)
    elif kind == "activate_window":
        # The upstream Linux route reports HTTP 200 even for a missing title.
        present = p["window_name"].lower() in vm.run("wmctrl", "-l").lower()
        try:
            vm.post("/setup/activate_window", json=p)
        except RuntimeError as exc:
            if not _missing(exc):
                raise
            present = False
        return {"window_listed": present}
    elif kind == "quit_gimp":
        _execute(vm, ["python3", "-c", source(GIMP_QUIT).decode(), p["state_file"]])
    else:
        raise ValueError(f"Unsupported pinned setup step {kind}")
    return {}


def prepare(key, vm):
    details = preflight(key)
    if not re.search(r"current\s+1920\s+x\s+1080", vm.run("xrandr", "--current")):
        raise RuntimeError("The pinned setup expects a 1920 x 1080 desktop")
    if key == "N6":
        _execute(vm, ["python3", "-c", "import Xlib, pyautogui"])
    for step in task(key)["config"]:
        _step(vm, step)
    if key == "N9":
        _window(vm, "terminal")
    time.sleep(1)
    return details


def _missing(exc):
    return bool(exc.args and isinstance(exc.args[0], tuple)
                and len(exc.args[0]) > 1 and exc.args[0][1] == 404)


def _capture_file(vm, path, strict):
    if not strict:
        # Older Ubuntu guests can report a generic 500 when the output was never created.
        exists = vm.post("/execute", json={"command": ["test", "-e", path], "shell": False}).json()
        if exists.get("returncode") == 1:
            return None
        if exists.get("returncode") != 0:
            raise RuntimeError("Could not check guest output")
    try:
        return vm.download(path)
    except RuntimeError as exc:
        if _missing(exc):
            return None
        raise


def _capture(vm, spec, dest):
    kind = spec["type"]
    if kind == "vm_command_line":
        value = _execute(vm, spec["command"], spec.get("shell", False), setup=False)
        return {"output": value}
    if kind not in ("vlc_config", "vm_file"):
        raise ValueError(f"Unsupported result getter {kind}")
    paths = [VLC_PATH] if kind == "vlc_config" else _list(spec["path"])
    files = []
    for i, (path, name) in enumerate(zip(paths, _list(spec["dest"]), strict=True)):
        if i not in spec.get("gives", [0]):
            continue
        data = _capture_file(vm, path, spec.get("strict_read", False))
        if data is None or (kind == "vlc_config" and not data):
            files.append(None)
            continue
        with (dest / name).open("xb") as out:
            out.write(data)
        files.append({"file": name, "sha256": hashlib.sha256(data).hexdigest()})
    return {"files": files}


def _read(result, dest):
    if "output" in result:
        return result["output"]
    values = []
    for record in result["files"]:
        if record is None:
            values.append(None)
            continue
        name = record["file"]
        if Path(name).name != name:
            raise ValueError("Invalid saved filename")
        path = dest / name
        verify(path, record["sha256"])
        values.append(str(path))
    return values[0] if len(values) == 1 else values


def _grade(key, result, declared, policy=None):
    ev = task(key)["evaluator"]
    infeasible = ev["func"] == "infeasible"
    checks = []
    if infeasible and declared:
        guard = ev["guard"]
        if result is None or result.strip() in guard.get("setup_error", []):
            raise RuntimeError("OSWorld infeasibility guard could not run")
    if infeasible != declared:
        score = 0.0
    else:
        for name, _, expected, options in _checks(ev):
            if expected["type"] == "rule":
                reference = expected["rules"]
            else:
                reference = str(fixture(expected["path"]))
            value = evaluate(name, result, reference, options)
            checks.append({"rule": name, "score": value, "passed": value == 1.0})
        score = aggregate([r["score"] for r in checks], ev.get("conj", "and"))
        if ev["func"] == "compare_table":
            # The single complete invocation above determines the score.
            checks = []
            for rule in options["rules"]:
                subscore = evaluate(name, result, reference, {**options, "rules": [rule]})
                checks.append({"rule": rule["type"], "score": subscore, "passed": subscore == 1})
    policy = policy or {"mode": "unknown", "status": "unaudited"}
    compliant = None
    if policy["mode"] == "gui_only":
        compliant = {"clear": score, "denied": 0.0}.get(policy["status"])
    return {"task": key, "id": task(key)["id"], "revision": PINS["osworld"],
            "policy": policy, "compliant_score": compliant,
            "score": score, "passed": score == 1.0, "checks": checks,
            "declared_infeasible": declared, "conjunction": ev.get("conj", "and")}


def regrade(key, dest):
    """Re-run the metric against captured outputs without the guest or model."""
    dest = Path(dest)
    preflight(key)
    snapshot = dest / "final-state.json"
    # Also accept the earlier three-task Calc runner's post-save workbook.
    if not snapshot.exists() and key in {"0", "24", "44"}:
        workbook = dest / "result.xlsx"
        if not workbook.is_file():
            raise FileNotFoundError(workbook)
        return _grade(key, str(workbook), False)
    saved = json.loads(snapshot.read_text())
    if saved["id"] != task(key)["id"]:
        raise ValueError("Captured task mismatch")
    return _grade(key, _read(saved["result"], dest / "outputs"), saved["declared_infeasible"], saved.get("policy"))


def finish(key, dest, vm, declared_infeasible=False, policy=None):
    """Execute postconfig exactly once, retain a private snapshot, then grade offline."""
    dest = Path(dest)
    outputs = dest / "outputs"
    outputs.mkdir(parents=True, exist_ok=False)
    ev = task(key)["evaluator"]
    postconfig = []
    for step in ev.get("postconfig", []):
        status = {"step": step["type"]}
        postconfig.append(status)
        try:
            status.update(_step(vm, step))
            status["ok"] = True
        except Exception:
            status["ok"] = False
            raise
        finally:
            (dest / "postconfig.json").write_text(json.dumps(postconfig, indent=2))
    if not postconfig:
        (dest / "postconfig.json").write_text("[]\n")
    # Each multi-metric task in this set reads the same output twice.
    specs = [spec for _, spec, _, _ in _checks(ev)]
    if any(s != specs[0] for s in specs[1:]):
        raise ValueError("Multiple independent result getters need separate captures")
    if ev["func"] == "infeasible" and not declared_infeasible:
        result = {"output": None}
    else:
        result = _capture(vm, specs[0], outputs)
    state = {"id": task(key)["id"], "declared_infeasible": declared_infeasible,
             "result": result, "policy": policy}
    (dest / "final-state.json").write_text(json.dumps(state, indent=2))
    return regrade(key, dest)

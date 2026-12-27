"""Offline controls. Run as python -m scripts.osworld.controls after staging."""
import json
import time
from contextlib import nullcontext
import sys
import zipfile
from xml.etree import ElementTree
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

from .metrics import aggregate
from .stage import fixture
from .tasks import KEYS, _grade, _window, finish, preflight, regrade, task
from . import relay, runner


class TraceControls(unittest.TestCase):
    def test_disconnected_client_does_not_replay_or_prevent_shutdown(self):
        dropped = Mock()
        dropped.sendall.side_effect = BrokenPipeError()
        relay._deliver(dropped, b"reply")
        dropped.sendall.assert_called_once_with(b"reply")
        shutdown = Mock()
        relay._deliver(shutdown, b"closed\n")
        shutdown.sendall.assert_called_once_with(b"closed\n")

    def test_repeat_counts(self):
        repeated = {"repeat": 5, "text": "Right"}
        for step in ({"key": repeated}, {"tool": "key", "args": repeated}, {"tool": "key", "arguments": repeated}):
            self.assertEqual(runner._repeats(step), 1)
        for step in ({"tool": "type", "arguments": repeated}, {"key": {"repeat": 1}}, None):
            self.assertEqual(runner._repeats(step), 0)


def original(key):
    return str(fixture(task(key)["config"][0]["parameters"]["files"][0]["url"]))


def simulate(key, result, declared=False):
    return _grade(key, result, declared)["score"]


class Controls(unittest.TestCase):
    def test_pins(self):
        for key in KEYS:
            self.assertEqual(preflight(key)["id"], task(key)["id"])

    def test_writer(self):
        partial = _grade("N1", original("N1"), False)
        self.assertEqual([c["score"] for c in partial["checks"]], [1, 0])
        self.assertEqual(partial["score"], 0)
        self.assertEqual(simulate("N2", original("N2")), 0)
        for key in ["N1", "N2", "N5"]:
            refs = task(key)["evaluator"]["expected"]
            ref = refs[0] if isinstance(refs, list) else refs
            self.assertEqual(simulate(key, str(fixture(ref["path"]))), 1)
        self.assertEqual(simulate("N5", None), 0)
        self.assertEqual(simulate("N5", original("N1")), 0)

    def test_auto_save(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "registrymodifications.xcu"
            for enabled, minutes, expected in [("true", 3, 1), ("false", 3, 0), ("true", 10, 0)]:
                path.write_text(
                    '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
                    '<item oor:path="/org.openoffice.Office.Common/Save/Document">'
                    f'<prop oor:name="AutoSave"><value>{enabled}</value></prop>'
                    f'<prop oor:name="AutoSaveTimeIntervall"><value>{minutes}</value></prop>'
                    '</item></oor:items>')
                self.assertEqual(simulate("N3", str(path)), expected)

    def test_vlc(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "vlcrc"
            for content, expected in [("#qt-bgcone=0", 0), ("qt-bgcone=0", 1),
                                      ("qt-bgcone=0\nqt-bgcone=1", 0)]:
                path.write_text(content)
                self.assertEqual(simulate("N4", str(path)), expected)

    def test_gimp(self):
        self.assertEqual(simulate("N6", "filters-vignette"), 1)
        self.assertEqual(simulate("N6", "failed filters-vignette"), 0)
        self.assertEqual(simulate("N6", ""), 0)

    def test_slide_alternatives(self):
        self.assertEqual(simulate("N7", original("N7")), 0)
        for ref in task("N7")["evaluator"]["expected"]:
            self.assertEqual(simulate("N7", str(fixture(ref["path"]))), 1)
        self.assertEqual(aggregate([0, 1], "or"), 1)
        self.assertEqual(aggregate([0, 1], "and"), 0)
        self.assertEqual(aggregate([0.5, 1], "and"), 0.75)

    def test_pdf_forms(self):
        # Generate private positive controls from the upstream rule and template.
        # None of these validation files are sent to the VM.
        import fitz
        cfg = task("N8")
        template = fixture(cfg["config"][0]["parameters"]["files"][1]["url"])
        self.assertEqual(simulate("N8", [None] * 7), 0)
        with tempfile.TemporaryDirectory() as d:
            paths = []
            for i, ref in enumerate(cfg["evaluator"]["expected"]["rules"]["employees"]):
                path = Path(d) / f"{i}.pdf"
                fields = {k.upper().replace("_", " ") + "Row1": v
                          for k, v in ref["fields"].items()}
                fields.update({rating.upper() + title: "√"
                               for title, rating in ref["ratings"].items()})
                with fitz.open(template) as doc:
                    page = doc[0]
                    for widget in page.widgets():
                        if widget.field_name in fields:
                            widget.field_value = fields.pop(widget.field_name)
                            widget.update()
                    self.assertFalse(fields)
                    doc.save(path)
                paths.append(str(path))
            self.assertEqual(simulate("N8", paths), 1)
            self.assertEqual(simulate("N8", [None, *paths[1:]]), round(6 / 7, 4))

    def test_infeasible(self):
        self.assertEqual(simulate("N9", "UNCHANGED\n", True), 1)
        self.assertEqual(simulate("N9", "CHANGED\n", True), 0)
        self.assertEqual(simulate("N9", "UNCHANGED\n", False), 0)
        self.assertEqual(simulate("N9", None, False), 0)
        for output in ("GUARD_ERROR\n", "", None):
            with self.assertRaises(RuntimeError):
                simulate("N9", output, True)

    def test_offline_snapshot(self):
        # An I/O failure is distinct from an absent file. Never silently award
        # an offline regrade if the captured result has changed.
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d) / "case"
            vm = SimpleNamespace(download=lambda path: b"<xml/>",
                                 post=lambda *a, **kw: None)
            grade = finish("N3", dest, vm)
            with self.assertRaises(FileExistsError):
                finish("N3", dest, vm)
            vm.download = Mock(side_effect=RuntimeError(("/file", 500)))
            with self.assertRaises(RuntimeError):
                finish("N3", Path(d) / "failed", vm)
            self.assertEqual(grade["score"], 0)
            self.assertEqual(grade, regrade("N3", dest))
            (dest / "outputs" / "registrymodifications.xcu").write_bytes(b"changed")
            with self.assertRaises(ValueError):
                regrade("N3", dest)

    def test_calc_and_source_preservation(self):
        for key in ("0", "44", "24"):
            ref = fixture(task(key)["evaluator"]["expected"]["path"])
            self.assertEqual(simulate(key, original(key)), 0)
            self.assertEqual(simulate(key, str(ref)), 1)
        # Change an original value without clearing computed formula caches.
        part = "xl/worksheets/sheet2.xml"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "result.xlsx"
            with zipfile.ZipFile(ref) as src, zipfile.ZipFile(path, "w") as out:
                for name in src.namelist():
                    data = src.read(name)
                    if name == part:
                        xml = ElementTree.fromstring(data)
                        cell = xml.find(".//{*}c[@r='A2']/{*}v")
                        cell.text = str(float(cell.text) + 100)
                        data = ElementTree.tostring(xml)
                    out.writestr(name, data)
            grade = regrade("24", tmp)
            self.assertEqual(grade["score"], 0)
            self.assertEqual([c["score"] for c in grade["checks"]], [1, 0])

    def test_vlc_shutdown_race(self):
        vm = Mock()
        vm.run.side_effect = [RuntimeError("BadWindow"), ""]
        _window(vm, "vlc", closed=True)
        vm.run.side_effect = RuntimeError("disconnected")
        with self.assertRaises(RuntimeError):
            _window(vm, "vlc", closed=True)

    def test_setup_failure(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(runner, "boot", side_effect=TimeoutError):
            record = runner.trial("N1", Path(tmp) / "run", None, "test", None)
            self.assertEqual(record["outcome"], "setup_error")
            self.assertNotIn("grade", record)

    def test_terminal_stop_preserves_grade_and_next_trial(self):
        vm = Mock()
        vm.versions.return_value = {}
        vm.run.return_value = "current 1920 x 1080 Terminal"
        vm.post.return_value.json.return_value = {"returncode": 0, "output": "UNCHANGED\n"}
        vm.connect.return_value = ({"name": "test"}, [])
        responses = [{"outcome": "timeout"}, {"outcome": "FAIL"}]
        with tempfile.TemporaryDirectory() as tmp, patch.object(runner, "boot", return_value=nullcontext(vm)), \
                patch.object(runner, "interact", side_effect=responses), patch("time.sleep"):
            for i, expected in enumerate((0.0, 1.0)):
                trial = Path(tmp) / str(i)
                result = runner.trial("N9", trial, None, "test", None)
                self.assertEqual(result["grade"]["score"], expected)
                self.assertEqual(regrade("N9", trial), result["grade"])

    def adapter(self, code, rpc=None, seconds=2):
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d)
            exe = dest / "dummy"
            exe.write_text(f"#!{sys.executable}\nimport time,json\ninput()\n" + code)
            exe.chmod(0o700)
            vm = SimpleNamespace(rpc=rpc)
            result = runner.interact(vm, exe, "test", "instruction", [], dest,
                                     {"calls": 1, "turns": 1, "seconds": seconds})
            trace = (dest / "events.jsonl").read_text()
            self.assertNotIn("private", trace)
            return result["outcome"], [json.loads(r)["event"] for r in trace.splitlines()]

    def test_explicit_or_forced_stop(self):
        finish_line = 'print(json.dumps({"model":"test","finish":"FAIL"}))'
        self.assertEqual(self.adapter(finish_line), ("FAIL", []))
        forced = 'print(json.dumps({"model":"test","finish":"FAIL","forced_max_steps":True}))'
        self.assertEqual(self.adapter(forced), ("call_limit", []))
        reset = 'print(end=chr(27)+"[0m",flush=True)\ntime.sleep(4)'
        self.assertEqual(self.adapter(reset, seconds=0.2), ("timeout", []))

    def test_redacted_relay(self):
        code = ('print(json.dumps({"name":"type","arguments":{"text":"private"}}),flush=True)\n'
                'input()\nprint(json.dumps({"finish":"DONE","model":"test"}))')
        self.assertEqual(self.adapter(code, Mock(side_effect=TimeoutError)),
                         ("relay_error", ["request", "unknown"]))
        self.assertEqual(self.adapter(code, lambda *_: time.sleep(2), seconds=0.5),
                         ("timeout", ["request", "unknown"]))
        reply = {"content": [{"type": "text", "text": '{"ok":true,"value":"private"}'}]}
        self.assertEqual(self.adapter(code, Mock(return_value=reply)),
                         ("DONE", ["request", "reply"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)

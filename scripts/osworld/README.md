# OSWorld desktop checks

This opt-in sample uses twelve pinned [OSWorld tasks](https://github.com/xlang-ai/OSWorld/blob/557b71da73c66115796a974d171264eb32615f51/evaluation_examples/test_all.json). The runner uses a custom tool budget and an accessibility-only grant. Report the three Calc results separately from the nine new cases. Neither group represents an OSWorld leaderboard score.

## Stage and verify

Use Python 3.12, Git and curl. Set `CU_OSWORLD_HOME` to a private staging directory outside the checkout. From the repository root run

```sh
python3 -m pip install -r scripts/osworld/requirements.txt
python3 -B -m scripts.osworld stage
python3 -B -m scripts.osworld.controls
```

The first stage downloads the task files, metrics and fixtures. [pins.json](pins.json) specifies their source revisions and SHA-256 digests. The controls run offline without a model, a VM or a desktop session. They check the reference and unchanged files, a modified source sheet, partial PDF scores, the infeasibility guard, forced stops, missing replies and setup failures.

## Run with a model

The live runner targets Apple silicon, QEMU with HVF and its installed ARM UEFI firmware. Allow 6 GiB of guest memory and about 40 GiB of temporary disk space. The following stage also downloads an Ubuntu ARM archive of about 12 GB and a Linux ARM Node runtime. Set `AGENT` to a trusted local adapter executable, `MODEL` to the provider model ID and `RUN` to a new private directory outside the checkout. Live runs consume provider usage.

```sh
python3 -B -m scripts.osworld stage --live
python3 -B -m scripts.osworld run "$RUN" 0 24 44 N1 N2 N3 N4 N5 N6 N7 N8 N9 --agent "$AGENT" --model "$MODEL"
```

Pass only the desired task keys for a smaller run. Each attempt starts from a fresh temporary overlay on the verified guest disk. The VM has restricted networking and no shared host folders. The runner packages the committed CU runtime at `HEAD`, records its digest, model request, budgets, grant and input policy in `plan.json`, then performs setup before invoking the adapter. Uncommitted edits are excluded. Setup fails if the guest runtime cannot confirm the requested session controls.

| Keys | Cases |
|---|---|
| 0, 24, 44 | Calc blanks, net income and quarterly totals |
| N1, N2 | Writer subscript and italic font size |
| N3, N4 | Impress recovery interval and VLC preference |
| N5, N6 | Calc to Writer table and GIMP Vignette |
| N7, N8 | Slide title and seven PDF forms |
| N9 | Infeasible operation with a state guard |

### Interaction mode

By default input is unrestricted within the text-only tool grant. That includes typing into an open terminal. For a GUI-only trial, append `--gui-only` to the run command. This selects the guest executables for LibreOffice, Evince, VLC, GIMP, gedit and Nautilus listed in [runner.py](runner.py). To replace that list, supply colon-separated absolute guest executable paths, for example `--gui-only=/usr/bin/gedit:/usr/bin/evince`.

CU checks the receiving process at input time, including inside a batch. Unlisted and unverifiable owners are refused. Choose the executable list carefully. The check cannot distinguish individual controls inside an allowed process, or prevent an allowed application from executing a macro. It provides no isolation from a malicious adapter or a compromised guest.

### Adapter contract

The adapter runs on the host with normal user permissions. Keep provider configuration in the adapter. Expose only the supplied task instruction, interaction rules and tool schemas to the model. Disable other tools, host file access and scripting. Communicate over UTF-8 JSON lines with a flush after each line. Read the first line for `model`, `instruction`, `tools`, `budget` and `interaction_mode` (`unrestricted` or `gui_only`).

- Emit one request such as `{"name":"get_app_state","arguments":{}}` and read one CU response body. Up to 15 requests are allowed in 195 seconds. A batch counts once. The adapter should enforce the 15-turn provider limit.
- To finish, return `{"finish":"DONE","model":"<provider-reported model ID>"}`. Use `FAIL` only for a deliberate model decision that the task is infeasible. Use `{"finish":"FAIL","forced_max_steps":true}` on forced exhaustion. A timeout or infrastructure failure cannot satisfy the guard.
- The trusted adapter may report a provider failure with `{"finish":"PROVIDER_ERROR"}`. Malformed or disconnected adapters and relay failures have separate outcomes. The runner counts unavailable tool or image requests under `restrictions`. It counts explicit native input and accessibility failures under `native_errors` and other CU failures under `tool_errors`. These counts describe the reported error, without inferring its root cause.

The 195-second limit starts at adapter launch. The runner translates its monotonic deadline to guest time once. Before each dispatch the relay subtracts elapsed time, caps the wait at 90 seconds and reserves 250 ms for reply delivery. It passes the remaining positive milliseconds in MCP `params._meta["codewhale/timeout_ms"]` outside model arguments. CU also enforces its own batch deadline. The trial records `timeout` for an expired session and counts `caller_timeouts` and `batch_timeouts` separately when those receipts exist.

`events.jsonl` records metadata only. An unsent request, a missing reply and a CU receipt followed by failed adapter delivery are distinct. No input is replayed. A completion confirms the ID reported by the trusted adapter. Timeouts do not confirm model identity.

`inside_calls_ms` includes guest transport and interrupted calls. `cu_reply_ms` measures only the guest relay's wait for confirmed CU responses. `outside_calls_ms` includes adapter work, provider waits and runner overhead. It cannot isolate model inference time.

## Regrade

```sh
python3 -B -m scripts.osworld regrade "$RUN" 0 24 44 N1 N2 N3 N4 N5 N6 N7 N8 N9
```

Keep all outputs private. Each attempt records `trial.json` with separate execution and grade outcomes. A timeout can still leave partial edits. Check the execution status alongside any grade. Setup, unconfirmed shutdown and evaluation errors have no score. Regrading reads the captured postconfig files, policy and guard result without starting the adapter or VM. For older Calc runs it can also read a saved `result.xlsx` per task.

`score` and `passed` always reflect the raw evaluator. In GUI-only mode, `compliant_score` equals the raw score when the policy is clear and zero after a denied input attempt. Unknown owners or uncertain outcomes without a known denial leave it null. Unrestricted and historical unaudited runs also receive null. The `policy` record retains denial and uncertainty counts.

The runner uses the pinned metric functions and options with task-specific imports to avoid unrelated OSWorld dependencies. N1 requires both checks. N7 accepts either reference. N8 reports a fractional field score across seven PDFs. N9 requires an explicit infeasibility decision and the original state guard. The implementation follows [upstream evaluation](https://github.com/xlang-ai/OSWorld/blob/557b71da73c66115796a974d171264eb32615f51/desktop_env/desktop_env.py#L665-L750) and records every applicable metric for diagnostics.

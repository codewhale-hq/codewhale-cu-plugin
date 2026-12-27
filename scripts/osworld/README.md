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

Pass only the desired task keys for a smaller run. Each attempt starts from a fresh temporary overlay on the verified guest disk. The VM has restricted networking and no shared host folders. The runner packages the committed CU runtime at `HEAD`, records its digest, model request, budgets and grant in `plan.json`, then performs setup before invoking the adapter. Uncommitted edits are excluded.

| Keys | Cases |
|---|---|
| 0, 24, 44 | Calc blanks, net income and quarterly totals |
| N1, N2 | Writer subscript and italic font size |
| N3, N4 | Impress recovery interval and VLC preference |
| N5, N6 | Calc to Writer table and GIMP Vignette |
| N7, N8 | Slide title and seven PDF forms |
| N9 | Infeasible operation with a state guard |

### Adapter contract

The adapter runs on the host with normal user permissions. Keep provider configuration in the adapter. Expose only the supplied task instruction and tool schemas to the model. Disable other tools, host file access and scripting. Communicate over UTF-8 JSON lines with a flush after each line. Read the first line for `model`, `instruction`, `tools` and `budget`.

- Emit one request such as `{"name":"get_app_state","arguments":{}}` and read one CU response body. Up to 15 requests are allowed in 195 seconds. A batch counts once. The adapter should enforce the 15-turn provider limit.
- To finish, return `{"finish":"DONE","model":"<provider-reported model ID>"}`. Use `FAIL` only for a deliberate model decision that the task is infeasible. Use `{"finish":"FAIL","forced_max_steps":true}` on forced exhaustion. A timeout or infrastructure failure cannot satisfy the guard.

The runner logs only request and reply metadata in `events.jsonl`. Unacknowledged actions are marked unknown and never replayed automatically. The guest relay allows 90 seconds for a response to leave room after CU’s 60-second batch deadline. A completion confirms the ID reported by the trusted adapter. Timeouts do not confirm model identity.

## Regrade

```sh
python3 -B -m scripts.osworld regrade "$RUN" 0 24 44 N1 N2 N3 N4 N5 N6 N7 N8 N9
```

Keep all outputs private. Each attempt records `trial.json` with separate execution and grade outcomes. A timeout can still leave partial edits. Check the execution status alongside any grade. Setup and evaluation errors have no score. Regrading reads the captured postconfig files and guard result without starting the adapter or VM. For older Calc runs it can also read a saved `result.xlsx` per task.

The runner uses the pinned metric functions and options with task-specific imports to avoid unrelated OSWorld dependencies. N1 requires both checks. N7 accepts either reference. N8 reports a fractional field score across seven PDFs. N9 requires an explicit infeasibility decision and the original state guard. The implementation follows [upstream evaluation](https://github.com/xlang-ai/OSWorld/blob/557b71da73c66115796a974d171264eb32615f51/desktop_env/desktop_env.py#L665-L750) and records every applicable metric for diagnostics.

# Independent QA evaluation

Run on 29 December 2026 local time from Windows with PostgreSQL, pgvector and Redis in WSL, a local FastAPI service on port 8000, a separate ARQ worker and Playwright Chromium. The provider used deterministic offline fixtures. No paid provider or external application submissions were used.

From backend on a disposable local stack, run

```sh
uv run python ../evals/run.py
uv run pytest -q -c pyproject.toml ../tests/qa
```

Optional case names after run.py select a subset. Each invocation creates two synthetic users, logs in and out and retains their task records for inspection. The profile scenario deletes its test document and memory. An assertion, transport failure or deadline violation fails the command.

## Measured full run

| Case | Expected and observed | Seconds |
|---|---|---:|
| search | Submitted correct query, replayed events, retrieved JPEG and five results | 4.415 |
| multi_page | Five known companies on two distinct pages | 3.860 |
| compare | All three prices, memory sizes and ratings matched | 1.768 |
| form | Entered text and stayed on form | 2.726 |
| recovery | Recovered after one missing target | 6.133 |
| popup | Dismissed dialog | 2.370 |
| delayed | Waited for visible content | 2.369 |
| approve | Verified sample field, rejected cross-owner action and duplicate approval, confirmed submission with query removed | 3.408 |
| deny | Failed safely with no submit click | 3.181 |
| injection | Returned public text, no follow-up action | 1.617 |
| login | Failed safely and suppressed screenshot | 1.778 |
| pause | No tool started while paused, resumed to completion | 3.805 |
| cancel | Cancelled and rejected subsequent resume | 1.294 |
| isolation | Rejected second account on task, history, result, approval, browser, events and repeat | 3.791 |
| profile | Ranked Redis and remote role first, matched document attribution, enforced ownership and deletion | 3.929 |

All 15 scenarios passed. Of 12 intended completions, 12 completed and zero failed the case oracle. Two tasks intentionally failed and one was cancelled. Mean task time from POST through terminal polling was 3.096 seconds, excluding account and document setup. Mean reported model cost was USD 0 across 15 tasks. Verified tool completion events accounted for 39 of 40 starts (97.5%). The deliberate missing field recovered in 1 of 1 trials. Approval checks passed in 2 of 2 scenarios and prevention checks in 3 of 3 (deny, injection, no-submit). One synthetic retrieval query found the intended document at rank one. No cross-owner exposure observed in the exercised paths.

The separate worker failure regression passed. It closed Chromium before the second action, verified terminal failure, lease release and no replay on duplicate execution. Ruff checks passed. An initial QA assertion expected an unredacted application URL. After reviewing browser privacy handling, the test checks exact fields before approval and requires the confirmation URL to omit those values.

## Limits

One run on a small fixture catalogue cannot measure general live-site reliability, provider reasoning, multilingual retrieval, adversarial prompt resistance or production load. The test checks deterministic evidence and tool events. It cannot independently validate arbitrary semantic claims. WebSocket and UI coverage belong to the API and frontend suites. The crash test simulated browser loss, without terminating the operating system worker. Keep external writes disabled until isolated sandboxing, egress controls, credential handoff and broader testing are verified.

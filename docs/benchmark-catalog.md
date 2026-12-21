# SpecMark benchmark catalogue

The eight benchmarks use synthetic tasks and fixtures. Keep prompts, exports and screenshots free of personal data, private URLs, credentials and customer material.

## Scenarios

Each version defines four criteria, with weights for quality (Q), coverage (C) and efficiency (E). The linked source defines the exact prompt, reference evidence, budgets and evaluator. A run retains its scenario version and recorded results.

Each criterion is a selectable task. A focused run asks for the selected tasks and keeps their IDs with the saved rubric. Selecting all four uses the original full benchmark. Sample replay uses the catalogue answers and applies the recorded task selection to their scoring and review.

| ID and version | Scenario | Automated evidence | Weights Q/C/E | Gate ceiling |
| --- | --- | --- | --- | --- |
| [BM-01 v2](../src/scenarios/bm01.js) | Assistant brief and patch | Matches 12 primary and four boundary vector results, three design trade-offs and a linked recommendation. Checks for a code block. | 45/35/20% | 60 |
| [BM-02 v1](../src/scenarios/bm02.js) | Review seeded defects | Matches five findings to changed lines, severities and triggers. Checks fixes and penalises false positives. | 50/30/20% | No gate |
| [BM-03 v1](../src/scenarios/bm03.js) | Plan decomposition and estimation | Checks the dependency graph, P50 and P90 critical paths and estimates, staffing, gates, rollback and migration order. | 45/35/20% | 60 |
| [BM-04 v1](../src/scenarios/bm04.js) | Zero-downtime rollout audit | Checks schema compatibility, warm probes, SIGTERM draining, router retries and coordinated route, watchdog and alert changes. | 45/35/20% | 50 |
| [BM-05 v1](../src/scenarios/bm05.js) | Parallel orchestration isolation | Checks a synthetic schedule for dependencies, overlap, worktree and file conflicts, retry, merge verification and scratch cleanup. | 45/30/25% | 60 |
| [BM-06 v2](../src/scenarios/bm06.js) | Temporal anchoring and windows | Checks exact time differences, Bangkok and UK timestamps with GMT or BST, and the record IDs outside the supplied window. | 50/35/15% | 60 |
| [BM-07 v2](../src/scenarios/bm07.js) | End-to-end resource envelope | Checks the supplied trace digest, provenance, OOM delta, memory, throttling, I/O, pressure, network, P95 latency and scratch cleanup. | 35/25/40% | 50 |
| [BM-08 v1](../src/scenarios/bm08.js) | Release handover brief | Checks the HOLD decision, 18/24 and 75% QA results, action owners and UTC times, and the unconfirmed support status. | 45/35/20% | 50 |

BM-01 compares reported vector results. A reviewer must verify the submitted helper and its runtime behaviour. Correct reported results and a code block leave the gate pending manual verification.

BM-05 evaluates the proposed schedule against its fixture. BM-07 checks calculations against a pre-recorded synthetic trace, including when a live model answers. Live measurement claims require separate evidence and manual review.

BM-08 checks labelled claims and the two action rows in a short Markdown brief. The decision and QA arithmetic form its gate. The playback examples show a correct handover, a wrong pass rate and conflicting advice with incorrect handover facts.

## Score bases

Quality measures correctness. Coverage measures criterion evidence. Efficiency uses weighted budget ratios and depends on sufficient quality and coverage. A hard-gate failure removes efficiency credit and caps the automated score.

| Score basis | Evidence used |
| --- | --- |
| `full` | Quality, coverage and all required efficiency inputs. |
| `quality-coverage-cost-latency` | Quality and coverage plus efficiency from known cost and latency. A suitable resource measure is missing. |
| `quality-coverage` | Quality and coverage only. Cost or latency evidence is incomplete. |
| `focused` | Quality and coverage for the selected tasks. Full gate, clean first-pass and efficiency results are unset. |
| `manual` | Automated score unavailable, including for an edited prompt. |

An incomplete spend subtotal cannot substitute for total cost. Runner samples cannot stand in for a model's resource measurement. Replay scores and metrics describe the simulated fixtures.

## Human review

For a finished run, blind review shows completed answers in random order. A review score is `25 × (mean criterion rating − 1)`. Each criterion has equal weight. The result uses the median of the latest criterion review from each distinct reviewer name. It reports the reviewer count and score spread. The automatic score, checks and gate status remain in the record.

For BM-08, review whether the rationale explains the hold, the handover supports action and the prose stays within the supplied facts. The automatic checks cover the specified evidence.

See the [benchmark plan](benchmark-plan.md) for timing, comparison and telemetry boundaries.

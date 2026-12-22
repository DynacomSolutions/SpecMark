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
| [BM-09 v1](../src/scenarios/creative.js) | Interactive launch website | Reads the Kestrel R1 hero, three keyboard-reachable hotspots, synchronised kit contents, and phone/desktop accessibility settings. | Objective percent | No gate |
| [BM-10 v1](../src/scenarios/creative.js) | Product launch film | Reads lens-to-airframe reveal order, flight feature timing, a two-second closing pack shot, and playback/export pacing. | Objective percent | No gate |
| [BM-11 v1](../src/scenarios/creative.js) | Game cinematic | Reads ordered landmarks, two continuous flight tracks, the forward-axis leader change, and the resolved replayable ending. | Objective percent | No gate |
| [BM-12 v1](../src/scenarios/creative.js) | Playable WebGL race | Reads course gates, elapsed-time movement, ordered single-count crossings, recovered misses, pause arithmetic and restart reset data. | Objective percent | No gate |
| [BM-13 v1](../src/scenarios/creative.js) | 3D product collection | Reads named mesh geometry, matched accessories, distinct studio materials, viewer controls and a reopening glTF export. | Objective percent | No gate |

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

## BM-09 to BM-13 objective contract

The five creative scenarios have two separate score paths. The product score is deterministic and independent from the human rubric. Human review criteria remain available for the finished visual experience, but they do not change `evaluation.score`.

The submitted HTML must contain exactly one element with `id="specmark-product"` and `type="application/json"`. The evaluator parses this data as JSON and never executes submitted HTML, JavaScript or media. Missing HTML, a missing block, malformed JSON or missing target data gives zero for every selected criterion. A prose list of keywords or a self-reported pass flag has no effect.

Focused prompts request only the selected acceptance criteria and the nested data that those checks need. The deterministic score checks static HTML, SVG and embedded product data. A person must review visual quality, interaction, playability and export behaviour from the finished product.

BM-09 checks the Kestrel R1 hero and CTA, exactly three distinct camera, airframe and rotor reveals with keyboard evidence, both kit options with matching contents and confirmation, and phone/desktop breakpoints with keyboard and reduced-motion settings.

BM-10 checks contiguous clip timing from zero, a controlled lens-to-airframe reveal, a water flight clip with visible feature copy, a final Kestrel R1 pack shot held for at least two seconds, and pause, seek, replay and constant-frame-rate local export data.

BM-11 checks ordered start, arch and finish timestamps, two continuous drone tracks with acceleration, banking and rotor motion, a forward-axis first-person overtake with a recorded leader change, and a settled resolved ending with replay and local export.

BM-12 checks three rendered gates in order, movement bounded by elapsed time and speed, keyboard and touch controls, one crossing event per gate, recovered misses, and clock arithmetic that subtracts paused time and resets on restart. The gate and clock checks use event records and cannot be satisfied by declared booleans alone.

BM-13 checks named airframe, shell, four rotor guards, camera, controller and goggles with positive geometry and clearances, five distinct studio material responses, matched accessory scale, viewer controls and a reopening glTF export.

Focused runs retain the requested criterion order and calculate the percent from those checks only. They do not apply a full-run gate. The catalogue examples remain short illustrative concepts. Deterministic replay fixtures are available through the separate `evaluateExample` path and are not inserted into the visible sample transcript.

## Human review

For a finished run, blind review shows completed answers in random order. A review score is `25 × (mean criterion rating − 1)`. Each criterion has equal weight. The result uses the median of the latest criterion review from each distinct reviewer name. It reports the reviewer count and score spread. The automatic score, checks and gate status remain in the record.

For BM-08, review whether the rationale explains the hold, the handover supports action and the prose stays within the supplied facts. The automatic checks cover the specified evidence.

See the [benchmark plan](benchmark-plan.md) for timing, comparison and telemetry boundaries.

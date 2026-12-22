# SpecMark benchmark plan

## Implemented workflow

The setup page selects a versioned scenario, shared prompt, models and lane-specific settings. Selected lanes run concurrently. Each configured route runs its direct-model steps in order and passes the previous answer forward.

The run page shows chronological transcripts and final answers. Answers render Markdown, tables, JSON and code without interpreting raw HTML. Public summaries, tool notices, usage and criterion evidence appear in expandable details. Live history stores the run snapshot and ordered, redacted events. The snapshot records the scenario version, prompt and hash, UTC anchor, model metadata, settings and question mode.

Replay uses fictional answers and simulated metrics stored in the browser. Live mode sends requests through the server gateway and persists records in SQLite or PostgreSQL. Optional private archives capture terminal run data. See [runtime configuration](configuration.md) and [archives](archives.md).

For a short individual baseline, run BM-08 with one direct model and its built-in prompt. Inspect the Markdown decision and action table first, then compare the four checks with the brief. Review the rationale, actionability and any unsupported claims separately.

## Clarifications and time

**Answer automatically** asks each model to make reasonable assumptions and proceed independently. If a model still uses the clarification protocol, the gateway asks it to resolve the question itself. Both modes instruct models to avoid approval requests, credentials and external actions.

With automatic answers off, the asking step waits for an operator reply while other lanes continue. The journal records the question, answer, route step, scope and which lanes can continue. It labels the first step as main and later steps as subagent. The runner reuses the first accepted answer for matching questions in the same run. Reloading the run restores pending questions while its original worker is active.

Lane active time excludes that lane's human wait. Run active time excludes the union of intervals in which all remaining work is blocked by human questions. Wall time still includes waits. Model latency for automated scoring excludes human wait. Clarification requests count towards usage and spend. See the [HTTP API](api.md) and [gateway reference](gateway.md).

## Comparison and review

Use the same scenario version, prompt, UTC anchor and question mode for comparisons. Record effective model settings and route steps. Use the built-in prompt for automated checks. Editing it leaves those checks and scores pending human review.

Check gate results and first-pass status before comparing scores. Compare like score bases. The results table uses common quality and coverage within the same ranking tier when score bases differ. The [catalogue](benchmark-catalog.md) gives the check and scoring rules.

Blind review presents completed answers in random order with model metadata, scores and usage hidden. Answer text remains visible and can contain self-identification. Reviewers enter a name or alias and rate each criterion from 1 to 5. They can add a separate note to each rating. For creative briefs, the Summary also offers a direct review of the visible final product. The review record indicates whether the model name was hidden. The saved automatic result and gate evidence remain available.

## Cost and telemetry

Reported charges take precedence over tariff estimates. Include known spend from failed or cancelled attempts when the gateway records it. If the total is incomplete, report the known subtotal and mark it partial. Cost per clean first pass divides complete spend by the number of confirmed clean answers. The table also reports unknown first-pass outcomes.

Gateway tokens, request latency and time to first token describe the model requests. Runner CPU, memory, I/O, pressure, network and storage samples describe the execution environment and can include unrelated activity. Use [resource metrics](resource-metrics.md) for their provenance. BM-07 scores interpretation of a supplied trace. Use independent evidence to review live resource claims.

## Proposed work

Research goals include general lead-and-worker graphs, learned routing and sandboxed runner workloads. The implemented route is an ordered model sequence. The application relies on an external access-control layer. Provider billing reconciliation and application accounts remain outside the current scope.

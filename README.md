# SpecMark

SpecMark is an abstract benchmark harness that compares model answers and ordered model routes on eight synthetic benchmarks. It uses the official TypeScript SDKs (`@anthropic-ai/claude-agent-sdk` and `@openai/codex-sdk`) for Claude and Codex runs and the unmodified `agy -p` CLI for Gemini runs, while reserving direct HTTP protocols strictly for genuine billed API-key or self-hosted/local endpoints. It also includes five creative briefs for a launch website, launch film, game cinematic, playable WebGL race and 3D product collection, with local replay, saved transcripts, deterministic checks and blind review.

## Run locally

Use Node.js 22.16 or newer and npm.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:4173>. Without a configured gateway, the app replays fictional answers and simulated metrics. Replay history and reviews stay in this browser. Replay models, timings, usage and rates are illustrative. Creative replays score sample product data. Their displayed concepts illustrate the briefs.

Run `npm run check` for syntax checks and offline tests. Replay and tests contact no model provider.

## Use the workspace

1. In setup, choose a scenario from **Browse scenarios**, then select the steps to run. Choose one or more models or routes. Use **Settings** to adjust each lane.
2. Use the built-in prompt for automated benchmark scoring. Edit the shared prompt for a human-scored run. **Restore** reinstates the built-in prompt. An edited prompt is marked **Edited · Manual scoring**.
3. Leave **Answer automatically** selected to let models resolve ambiguities independently. Clear it to answer clarification questions from the transcript. The affected lane waits while other lanes continue.
4. Start the run. The run page shows status, timing and horizontally scrollable transcripts. Open **Checks and review history** for evidence, notes and usage.
5. Compare the **Auto** benchmark score with **Your score**. Each value shows /100. Select a model row in the score table to show its final product, evidence and review form. Product selection uses the row, with no separate dropdown.
6. For a blind review, select **Start blind review**. Completed answers appear in random order with model metadata, scores and usage hidden. Rate each criterion from 1 to 5 and add an optional note for each score. Creative briefs also support a visible review in **Summary**.

For a short first run, select **BM-08 Release handover brief** and one model. The answer includes a release decision and a Markdown handover table.

The run page renders Markdown, tables and code. Creative answers can show a static preview in **Final product**. **Download HTML as text** saves the detected HTML as `final-product.html.txt`. Inspect scripts and external references before any isolated offline test. **History** reopens saved runs. Live run history is stored on the server.

## Configure live runs

Configure official SDK and CLI runners (`claude-cli` via `@anthropic-ai/claude-agent-sdk`, `codex-cli` via `@openai/codex-sdk`, and `agy-cli` via `agy -p`) or a trusted HTTPS gateway for genuine billed API-key and self-hosted/local endpoints on the Node server. Keep all credentials server-side. Live runs can incur charges. The service has no application login. Restrict access to authorised operators. See [model gateway and SDK/CLI runners](docs/gateway.md), [runtime configuration](docs/configuration.md), [private deployment](docs/deployment.md) and the [HTTP API](docs/api.md).

See the [benchmark catalogue](docs/benchmark-catalog.md) for scenario versions and checks, and the [benchmark plan](docs/benchmark-plan.md) for comparison rules, evidence limits and planned work.

## Public data

Use invented entities and synthetic prompts, fixtures, screenshots and exports. Keep credentials, private URLs, personal data, customer content, private source code and raw provider headers out of the repository.

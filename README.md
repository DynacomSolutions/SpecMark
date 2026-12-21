# SpecMark

SpecMark compares model answers and ordered model routes on eight synthetic benchmarks. It supports local replay, live gateway runs, saved transcripts, deterministic checks and blind review.

## Run locally

Use Node.js 22.16 or newer and npm.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:4173>. Without a configured gateway, the app replays fictional answers and simulated metrics. Replay history and reviews stay in this browser.

Run `npm run check` for syntax checks and offline tests. Replay and tests contact no model provider.

## Use the workspace

1. In setup, choose a scenario and one or more models or routes. Use **Settings** to adjust each lane.
2. For a live run, use the built-in prompt for automated scoring or edit the shared prompt for human scoring. **Restore** reinstates the built-in prompt.
3. Leave **Answer automatically** selected to let models resolve ambiguities independently. Clear it to answer clarification questions from the transcript.
4. Start the run. The run page shows status, timing and horizontally scrollable transcripts. Unaffected lanes continue while a lane waits for an answer.
5. Compare final answers in the transcripts and scores in the table below. Open the details for check evidence and usage. Select **Start blind review** to rate completed answers.

For a short first run, select **BM-08 Release handover brief** and one model. The answer includes a release decision and a Markdown handover table.

The run page renders Markdown, tables and code. **History** reopens saved runs. Live run history is stored on the server.

## Configure live runs

Configure a trusted HTTPS gateway and at least one direct model on the Node server. Keep all credentials server-side. Live runs can incur charges. The service has no application login. Restrict access to authorised operators. See [runtime configuration](docs/configuration.md), [private deployment](docs/deployment.md) and the [HTTP API](docs/api.md).

See the [benchmark catalogue](docs/benchmark-catalog.md) for scenario versions and checks, and the [benchmark plan](docs/benchmark-plan.md) for comparison rules, evidence limits and planned work.

## Public data

Use invented entities and synthetic prompts, fixtures, screenshots and exports. Keep credentials, private URLs, personal data, customer content, private source code and raw provider headers out of the repository.

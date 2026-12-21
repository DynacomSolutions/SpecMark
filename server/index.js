import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createGateway } from './gateway.js';
import { createHttpServer } from './http.js';
import { createRunner } from './runner.js';
import { createStore } from './store.js';
import { startTelemetry } from './telemetry.js';

export async function createApplication(options = {}) {
  const env = options.env ?? process.env;
  const catalogue = options.catalogue ?? await import('../src/scenarios.js');
  const gateway = options.gateway ?? createGateway(env);
  const store = options.store ?? await createStore(env);
  let archive;
  let runner;
  let server;
  try {
    let archiveRun = options.archiveRun;
    if (!archiveRun && ['1', 'true'].includes(env.SPECMARK_ARCHIVE_ENABLED)) {
      const { createArchive } = await import('./archive.js');
      archive = createArchive(env);
      archiveRun = ({ events, ...metadata }) => archive.write({ runId: metadata.id, metadata, events });
    }
    runner = createRunner({
      store, gateway, catalogue, env, startTelemetry: options.startTelemetry ?? startTelemetry,
      archiveRun,
    });
    server = await createHttpServer({ runner, env });
  } catch (error) {
    await Promise.allSettled([store.close(), archive?.close()]);
    throw error;
  }

  let closing;
  async function shutdown() {
    runner.beginDrain();
    // Close intake first. Requests already reading their body can now either
    // finish registration or receive 503 before the job set is drained.
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await runner.drain();
    await Promise.all([store.close(), archive?.close()]);
  }

  return {
    server, runner,
    async listen() {
      const port = Number(env.PORT ?? 4173);
      server.listen(port, env.HOST || '127.0.0.1');
      await once(server, 'listening');
      return server.address();
    },
    close() {
      closing ??= shutdown();
      return closing;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let app;
  try {
    app = await createApplication();
    await app.listen();
    const stop = () => app.close().catch(() => {
      console.error('SpecMark could not close cleanly.');
      process.exitCode = 1;
    });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    console.info('SpecMark is listening.');
  } catch {
    console.error('SpecMark could not start. Check the service and storage configuration.');
    await app?.close().catch(() => {});
    process.exitCode = 1;
  }
}

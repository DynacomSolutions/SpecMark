import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createGateway } from './gateway.js';
import { createHttpServer, createMetricsServer } from './http.js';
import { createRunner } from './runner.js';
import { createStore } from './store.js';
import { verifyReadOnlyLocalAPI } from './tailscale.js';
import { startTelemetry } from './telemetry.js';

function readMetricsPort(env) {
  if (env.SPECMARK_METRICS_PORT === undefined) return undefined;
  const value = String(env.SPECMARK_METRICS_PORT);
  const port = Number(value);
  if (!value || /\D/.test(value) || port > 65535) {
    throw new Error('Invalid SPECMARK_METRICS_PORT.');
  }
  return port;
}

async function bind(server, port, host) {
  server.listen(port, host);
  await once(server, 'listening');
  return server.address();
}

async function closeListener(server) {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
}

export async function createApplication(options = {}) {
  const env = options.env ?? process.env;
  const metricsPort = readMetricsPort(env);
  const catalogue = options.catalogue ?? await import('../src/scenarios.js');
  const gateway = options.gateway ?? createGateway(env);
  const store = options.store ?? await createStore(env);
  let archive;
  let runner;
  let server;
  let metricsServer;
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
    server = await createHttpServer({ runner, env, serveMetrics: metricsPort === undefined });
    if (metricsPort !== undefined) metricsServer = createMetricsServer({ runner });
  } catch (error) {
    await Promise.allSettled([store.close(), archive?.close()]);
    throw error;
  }

  let starting;
  let closing;
  async function start() {
    const host = env.HOST || '127.0.0.1';
    const port = Number(env.PORT ?? 4173);
    if (env.NODE_ENV === 'production' && env.SPECMARK_TAILSCALE_SOCKET) {
      await verifyReadOnlyLocalAPI(env.SPECMARK_TAILSCALE_SOCKET);
      if (closing) throw new Error('SpecMark is closing.');
    }
    if (gateway.hasDynamicProviders) {
      await runner.refreshModels({ force: true }).catch(() => {});
      if (closing) throw new Error('SpecMark is closing.');
    }
    if (metricsServer) await bind(metricsServer, metricsPort, host);
    if (closing) throw new Error('SpecMark is closing.');
    const address = await bind(server, port, host);
    if (closing) throw new Error('SpecMark is closing.');
    return address;
  }

  async function shutdown() {
    runner.beginDrain();
    await starting?.catch(() => {});
    // Close intake first. Requests already reading their body can now either
    // finish registration or receive 503 before the job set is drained.
    try {
      await closeListener(server);
      await runner.drain();
    } finally {
      await Promise.all([closeListener(metricsServer), store.close(), archive?.close()]);
    }
  }

  function close() {
    closing ??= shutdown();
    return closing;
  }

  return {
    server, metricsServer, runner,
    async listen() {
      if (closing) throw new Error('SpecMark is closing.');
      starting ??= start();
      try {
        return await starting;
      } catch (error) {
        await close().catch(() => {});
        throw error;
      }
    },
    close,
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

import { startServer } from './index';

const args = new Set(process.argv.slice(2));

const server = await startServer({
  demo: args.has('--demo') ? true : undefined,
  reapplyInputs: args.has('--reapply-inputs'),
});

const { config, store } = server;
console.log(
  `brain server on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}` +
    ` (${config.demo ? 'demo data' : 'private data'}, ${store.graph().topics.length} topics)`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}

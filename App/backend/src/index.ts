import { join } from 'node:path';
import { loadConfig } from './config';
import { AppService } from './app/app-service';
import { InMemoryStore } from './store/store';
import { PostgresStore } from './store/postgres-store';
import { WsHub } from './ws/ws-hub';
import { createHttpServer } from './http/server';
import { SEED_DEPUTADOS } from './seed';

export function start(): void {
  const config = loadConfig();
  const ws = new WsHub();
  const store = config.databaseUrl
    ? (new PostgresStore(config.databaseUrl) as unknown as InMemoryStore)
    : new InMemoryStore();

  if (store instanceof InMemoryStore) {
    store.seedDeputados(SEED_DEPUTADOS);
    console.log('[LOWDATAESC] store: in-memory (defina DATABASE_URL para PostgreSQL persistente)');
  } else {
    console.log('[LOWDATAESC] store: postgres');
  }

  const service = new AppService({
    store,
    ws,
    totpSecret: config.totpSecret,
    adminToken: config.adminToken,
    presidentActorId: 'presidente-001'
  });
  service.startTimeoutJob();

  const server = createHttpServer({ service, ws, adminToken: config.adminToken, staticDir: config.staticDir || join(process.cwd(), '..') });
  server.listen(config.port, () => {
    console.log('[LOWDATAESC] Split Repasse API v2 em http://localhost:' + config.port);
    console.log('[LOWDATAESC] WebSocket: ws://localhost:' + config.port + '/v2/ws');
  });

  const shutdown = () => {
    service.stopTimeoutJob();
    ws.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  start();
}

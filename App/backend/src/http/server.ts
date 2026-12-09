import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { AppService } from '../app/app-service';
import { GuardrailError } from '../domain/policy';
import { WsHub } from '../ws/ws-hub';
import { COMITE_ACTOR_ID, PRESIDENT_ACTOR_ID } from '../seed';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? MIME[extname(status === 200 ? '.html' : '.json')] ?? 'text/plain' : 'application/json; charset=utf-8',
    'x-request-id': Math.random().toString(36).slice(2)
  });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function actorOf(req: IncomingMessage): string {
  return String(req.headers['x-actor-id'] ?? PRESIDENT_ACTOR_ID);
}

export interface ServerDeps {
  service: AppService;
  ws: WsHub;
  adminToken: string | null;
  staticDir: string;
}

export function createHttpServer(deps: ServerDeps) {
  const { service, ws } = deps;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
        const file = join(deps.staticDir, 'index.html');
        if (deps.staticDir && existsSync(file)) {
          res.writeHead(200, { 'content-type': MIME['.html'] });
          res.end(readFileSync(file));
          return;
        }
        send(res, 200, { status: 'LOWDATAESC Split Repasse API v2', ws: '/v2/ws' });
        return;
      }

      if (req.method === 'GET' && path === '/v2/health') {
        send(res, 200, { status: 'ok', readOnly: service.readOnly });
        return;
      }

      if (path.startsWith('/v2/admin') && deps.adminToken) {
        const auth = req.headers.authorization ?? '';
        if (auth !== 'Bearer ' + deps.adminToken) {
          send(res, 401, { error: 'UNAUTHORIZED' });
          return;
        }
      }

      // PUBLICO
      if (req.method === 'GET' && path === '/v2/deputados') {
        send(res, 200, await service.listDeputados());
        return;
      }
      if (req.method === 'POST' && path === '/v2/split/execute') {
        const body = JSON.parse((await readBody(req)) || '{}');
        try {
          const result = await service.executeSplitRequest(body);
          send(res, 200, { txId: result.txId, hash: result.hash, allocations: result.allocations });
        } catch (err) {
          if (err instanceof GuardrailError && err.code === 'READ_ONLY') {
            send(res, 409, { error: 'READ_ONLY', message: err.message });
            return;
          }
          send(res, 422, { error: 'SPLIT_INVALID', message: (err as Error).message });
        }
        return;
      }
      if (req.method === 'GET' && path === '/v2/ledger') {
        const limit = Number(url.searchParams.get('limit') ?? 50);
        send(res, 200, await service.listLedger(limit));
        return;
      }

      // ADMIN
      if (req.method === 'GET' && path === '/v2/admin/split-config/current') {
        send(res, 200, await service.currentConfig());
        return;
      }
      if (req.method === 'POST' && path === '/v2/admin/split-config/draft') {
        send(res, 201, await service.createDraft(actorOf(req)));
        return;
      }
      let m = path.match(/^\/v2\/admin\/split-config\/draft\/([a-zA-Z0-9-]+)$/);
      if (req.method === 'PATCH' && m) {
        const body = JSON.parse((await readBody(req)) || '{}');
        try {
          send(res, 200, await service.patchDraft(m[1], actorOf(req), body));
        } catch (err) {
          if (err instanceof GuardrailError) {
            send(res, 422, { error: err.code, message: err.message });
            return;
          }
          throw err;
        }
        return;
      }
      m = path.match(/^\/v2\/admin\/split-config\/([a-zA-Z0-9-]+)\/(submit|approve|publish|simulate|diff)$/);
      if ((req.method === 'POST' || (req.method === 'GET' && path.endsWith('/diff'))) && m) {
        const [, configId, action] = m;
        const body = action === 'diff' ? {} : JSON.parse((await readBody(req)) || '{}');
        try {
          if (action === 'submit') {
            send(res, 202, await service.submitDraft(configId, actorOf(req)));
          } else if (action === 'approve') {
            send(res, 200, await service.approveDraft(configId, body.approverId ?? COMITE_ACTOR_ID));
          } else if (action === 'publish') {
            send(res, 200, await service.publishConfig(configId, actorOf(req), String(body.totp ?? '')));
          } else if (action === 'simulate') {
            send(res, 200, await service.simulate(configId, Number(body.valorTotalCents ?? 0)));
          } else if (action === 'diff') {
            send(res, 200, await service.diffConfig(configId));
          }
        } catch (err) {
          if (err instanceof GuardrailError) {
            const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'TOTP_INVALIDO' || err.code === 'SEGUNDA_ASSINATURA' ? 403 : 422;
            send(res, status, { error: err.code, message: err.message });
            return;
          }
          throw err;
        }
        return;
      }
      if (req.method === 'GET' && path === '/v2/admin/split-audit') {
        send(res, 200, await service.listAudit(url.searchParams.get('configId') ?? undefined));
        return;
      }
      if (req.method === 'GET' && path === '/v2/admin/status') {
        send(res, 200, service.statusSummary());
        return;
      }

      send(res, 404, { error: 'NOT_FOUND', path });
    } catch (err) {
      send(res, 500, { error: 'INTERNAL', message: (err as Error).message });
    }
  });

  ws.attach(server);
  return server;
}

export function serveStatic(server: ReturnType<typeof createServer>, staticDir: string, fallback: string): void {
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/v2/') || url.pathname === '/health') return;
    const candidates = [join(staticDir, url.pathname), join(staticDir, fallback)];
    for (const file of candidates) {
      if (existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(readFileSync(file));
        return;
      }
    }
  });
}

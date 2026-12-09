import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

interface Client {
  socket: WebSocket;
  channels: Set<string>;
}

export class WsHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<Client>();

  attach(server: { on(event: string, listener: (...args: any[]) => void): void }): void {
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/v2/ws') {
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        const client: Client = { socket: ws, channels: new Set(['public']) };
        this.clients.add(client);
        ws.on('message', (data) => {
          try {
            const msg = JSON.parse(String(data));
            if (msg.type === 'subscribe' && Array.isArray(msg.channels)) {
              client.channels = new Set(msg.channels);
            } else if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'connection_state', payload: { state: 'online' } }));
            }
          } catch {
            ws.send(JSON.stringify({ type: 'connection_state', payload: { state: 'offline' } }));
          }
        });
        ws.on('close', () => this.clients.delete(client));
        ws.send(JSON.stringify({ type: 'connection_state', payload: { state: 'online' } }));
      });
    });
  }

  broadcast(event: unknown, channels: string[]): void {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      if (channels.some((c) => client.channels.has(c))) {
        client.socket.send(payload);
      }
    }
  }

  close(): void {
    for (const c of this.clients) c.socket.close();
    this.clients.clear();
    this.wss?.close();
  }
}

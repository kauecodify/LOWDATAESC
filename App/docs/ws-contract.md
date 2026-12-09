# Contrato WebSocket — LOWDATAESC · Split Repasse v2

Endpoint: `ws(s)://<host>/v2/ws`
Autenticação: query `?token=<jwt>` (opcional para o canal `public`).

## Eventos servidor → cliente

```ts
type WsEvent =
  | { type:'split_executed';       payload:{ txId:string; allocations:Allocation[]; hash:string } }
  | { type:'balance_updated';      payload:{ deputadoId:string; saldoCents:number; deltaCents:number } }
  | { type:'audit_failed';         payload:{ txId:string; deputadoId:string; expectedHash:string; actualHash:string } }
  | { type:'split_config_updated'; payload:{ configId:string; version:string; hash:string } }
  | { type:'config_approval_requested'; payload:{ configId:string; version:string; requestedBy:string } }
  | { type:'read_only_entered';    payload:{ reason:'split_in_flight'; pendingTxIds:string[] } }
  | { type:'read_only_exited';     payload:{} }
  | { type:'connection_state';     payload:{ state:'online'|'offline'|'reconnecting' } };
```

## Mensagens cliente → servidor

```ts
type ClientMsg =
  | { type:'subscribe'; channels:('public'|'admin'|`user:${string}`)[] }
  | { type:'ping' };
```

## Regras de broadcast

- `split_executed` vai para os canais `public` e `admin`.
- `balance_updated` vai para o canal `public`.
- `audit_failed` vai apenas para o canal `admin` (role PRESIDENTE/COMITE).
- `read_only_entered` / `read_only_exited` refletem o bloqueio do painel durante
  repasse PENDENTE/PROCESSANDO.

## Reconexão

- Backoff exponencial `1s → 2s → 4s → 8s → 16s`, teto de 30s, máximo de 5 tentativas.
- Ao reconectar com sucesso, o cliente executa `GET /ledger?limit=50` para ressincronizar
  e reenvia `subscribe` com os canais desejados.
- O `index.html` golden reference e o hook `useWebSocket` do frontend React implementam
  exatamente este comportamento.

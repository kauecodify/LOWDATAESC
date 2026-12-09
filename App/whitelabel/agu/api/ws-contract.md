# CONTRATO WEBSOCKET — AGU SIMULAÇÃO DE REPASSE

Endpoint produção: `wss://sim-repasse.agu.example/api/v2/ws?token=<jwt>`
Autenticação: query `token` (JWT). Canal `public` funciona sem token em
ambiente de demonstração.

## 1. Eventos servidor → cliente

```ts
type WsServerEvent =
  // Streaming de processamento
  | { type:'split_started';    payload:{ txId:string; totalEntidades:number; valorTotalCents:number } }
  | { type:'split_chunk';      payload:{ txId:string; seq:number; items:LedgerEvent[]; hasMore:boolean } }
  | { type:'split_completed';  payload:{ txId:string; hashRaiz:string; elapsedMs:number;
                                          totalEntidades:number; distribuicao:Distribuicao } }
  | { type:'split_failed';     payload:{ txId:string; reason:string; processedUpTo:number } }

  // Saldo e auditoria
  | { type:'balance_updated';  payload:{ entidadeId:string; saldoCents:number; deltaCents:number } }
  | { type:'audit_failed';     payload:{ txId:string; entidadeId:string;
                                          expectedHash:string; actualHash:string } }

  // Config e governança
  | { type:'split_config_updated';      payload:{ configId:string; version:string; hash:string } }
  | { type:'config_approval_requested'; payload:{ configId:string; version:string; requestedBy:string } }

  // Estado do sistema
  | { type:'read_only_entered'; payload:{ reason:'split_in_flight'; pendingTxIds:string[] } }
  | { type:'read_only_exited';  payload:{} }
  | { type:'connection_state';  payload:{ state:'online'|'offline'|'reconnecting' } };
```

## 2. Mensagens cliente → servidor

```ts
type WsClientMsg =
  | { type:'subscribe';   channels:('public'|'admin'|`tx:${string}`)[] }
  | { type:'unsubscribe'; channels:string[] }
  | { type:'ping' };
```

## 3. Regras de streaming

1. `split_chunk` chega em ordem sequencial de `seq` (0, 1, 2, ...). O cliente
   pode reordenar por `seq` se detectar inversão (reconexão).
2. `hasMore=false` no último chunk do `txId`.
3. Backpressure: cliente sem consumo por 5s faz o servidor pausar o fluxo
   daquele `txId` e retomar ao voltar a consumir. Cliente lento nunca bloqueia
   outros assinantes.
4. ACK implícito: o cliente não envia confirmação explícita; a leitura do
   socket é o sinal de consumo.
5. `audit_failed` vai apenas para o canal `admin` (roles PRESIDENTE/COMITE).

## 4. Reconexão e resync

- Backoff exponencial: 1s, 2s, 4s, ... teto 30s, máximo 5 tentativas.
- Ao reconectar, o cliente faz `GET /simulacao/{txId}` para ressincronizar
  estado (status, processadas, hashRaiz).
- Se o `txId` já completou, o servidor envia `split_completed` imediatamente
  após o `subscribe tx:<txId>`.
- Chunks perdidos durante a desconexão são recuperados via
  `GET /simulacao/{txId}/ledger?offset=<processadas>`.

## 5. Frontend — aplicação de chunks

Buffer + `requestAnimationFrame`: chunks são acumulados em um buffer e
aplicados ao estado em um único render por frame (hook `useSimulacao`).
A lista de ledger é virtualizada (react-virtuoso) — o DOM nunca exibe mais
que ~40 linhas.

`aria-live="polite"` no container do ledger anuncia progresso
("chunk 3 de 8 · 300 de 728 entidades") sem interromper o leitor de tela.

## 6. Heartbeat

Cliente envia `ping` a cada 25s; servidor responde `pong` implícito
(qualquer tráfego valida o link). Ausência de tráfego por 60s fecha o socket
e dispara a reconexão com backoff.

# LOWDATAESC — Módulo `offline/` — Processamento Satelital Edge e Contingência Offline

Arquitetura de **Edge Computing satelital com contingência offline determinística** para a LOWDATAESC: failover automático terrestre ↔ satélite LEO/MEO sem queda de sessão, execução Zero Trust air-gapped com store-and-forward, continuidade dos rendimentos diários do pool de liquidez e das contas Escrow (Camada 6), e reconciliação idempotente com o core.

O módulo é **autossuficiente e sem dependências externas**: apenas `node:crypto`, `node:events` e `node:assert`. Toda aritmética monetária é **inteira em centavos**, compatível com as invariantes de `dividapublica/` (I1–I3), e a trilha local é encadeada com **SHA-256 no formato canônico C1–C5** (`0x` + 64 hex, gênesis `0x000…0`), reutilizando `dividapublica/src/canonical.ts`.

---

## 1. Diagrama de Fluxo Satelital

```
+------------------+        +---------------------+        +----------------------+        +-------------------+
|  Terminal Edge   |        | Transceiver         |        | Orquestrador Local   |        | Ledger Escrow     |
|  (PO/payment     |  <-->  | Satelital LEO/MEO   |  <-->  | (edge-escrow-engine  |  <-->  | (Camada 6 +       |
|   terminal)      |        | + Fibra/5G failover |        |  + pool-yield +      |        |  revenue-share)   |
+------------------+        +---------------------+        |  sync-journal)       |        +-------------------+
        |                            |                       +----------------------+               ^
        |  device fingerprint        |  telemetria RTT/             |        ^                      |
        |  (Camada 2)                |  jitter/loss/SNR             |        |                      |
        v                            v                              v        |                      |
+-------------------------------------------------------------------------------+   |                      |
|                    SatelliteLinkManager (multi-link failover)                 |   |                      |
|  FIBER --> FIVEG --> LEO_SAT (< 40ms) --> MEO_SAT --> OFFLINE_LOCAL           |   |                      |
|  compressao LZW de payloads financeiros + selagem (economia de banda)         |   |                      |
+-------------------------------------------------------------------------------+   |                      |
        |                                       |                                     |                      |
        |  operacao assinada (HMAC-HSM offline) |  Proof-of-Relay / Telemetry         |                      |
        v                                       v  Attestation                        |                      |
+-------------------------------+   +---------------------------------+         |                      |
| EdgeEscrowEngine (Zero Trust) |   | PoolYieldAccumulator            |         |                      |
| Camada 2 + TOTP/HSM offline   |   | relogio monotnico assinado      |         |                      |
| Camada 5 (limites de risco)   |   | rendimento diario idempotente   |         |                      |
| Camada 6 (saldo segregado)    |   | sem dupla contagem              |         |                      |
+---------------+---------------+   +----------------+----------------+         |                      |
                |                                    |                          v                      |
                v                                    v                  +-------+----------------------++
+-------------------------------------------------------------------------------+  |                      |
|                    SyncJournal (append-only SHA-256 encadeado)                 |--+                      |
|                    OfflineSyncQueue (Saga + Idempotency Keys)                  |                         |
+---------------------------------------+---------------------------------------+                         |
                                        |  link estavel: sync idempotente                                |
                                        v                                                                |
+-------------------------------------------------------------------------------+                        |
|            Core LOWDATAESC (engine/ + revenue-share/ + dividapublica/)         |------------------------+
|            aplicacao exatamente-uma-vez por idempotencyKey                     |
+-------------------------------------------------------------------------------+
```

### Máquina de estados do enlace

```
FIBER (8ms) ──queda──> FIVEG (18ms) ──queda──> LEO_SAT (28ms) ──blackout──> OFFLINE_LOCAL
    ^                     ^                        ^                            |
    |                     |                        |       reconexao (OFFLINE_EXIT)
    +---------------------+------------------------+ <--------------------------+
```

- `FAILOVER`: comutação entre enlaces físicos (nenhum pacote transacional é perdido — a operação é roteada ao novo enlace e confirmada pelo journal local).
- `OFFLINE_ENTER`: todos os enlaces DOWN → processamento 100% local (store-and-forward).
- `OFFLINE_EXIT`: primeiro enlace UP volta a operar e a fila `OfflineSyncQueue` reconcilia com o core.

---

## 2. Especificações de Latência

| Segmento | Alvo | Verificação |
|---|---|---|
| Enlace LEO (ida e volta, terminal → satélite → gateway) | **< 40 ms** (`LEO_TARGET_RTT_MS`) | `offline_link_active_rtt_ms{link="LEO_SAT"}` |
| Enlace MEO (fallback satelital) | < 130–160 ms (`MEO_TARGET_RTT_MS`) | `offline_link_rtt_ms{link="MEO_SAT"}` |
| Buffer local de selagem/compressão de payload | **< 2 ms** (`LOCAL_BUFFER_MAX_MS`) | assertion no E2E (`process.hrtime.bigint`) |
| Failover FIBER → 5G → LEO | 1 amostra degradada + 1 confirmação (hysteresis anti-flapping) | evento `route-change` do `SatelliteLinkManager` |
| Validação Zero Trust offline (Camada 2 + Camada 5) | < 1 ms local (sem rede) | `EdgeEscrowEngine.processOperation` |

A telemetria por enlace (`rttMs`, `jitterMs`, `packetLossPct`, `snrDb`, `bandwidthKbps`) alimenta a seleção dinâmica da rota de **menor RTT elegível** (estado `UP`). Enlace só é elegível com todos os limiares do descritor respeitados; violação de qualquer limiar marca `DEGRADED` (streak de degradação) e perda total de pacotes/SNR crítica marca `DOWN`.

### Economia de banda satelital

`compressFinancialPayload` aplica **LZW binário determinístico (códigos de 16 bits, dicionário até 65536 entradas)** com frame `[flag | corpo]`:

- `0x01` + stream LZW quando reduz bytes no cabo (lotes financeiros repetitivos: ratio típico ≈ 0.39);
- `0x00` + corpo cru quando a compressão não vence (payloads pequenos/entropia alta) — nunca se paga overhead sem ganho.

---

## 3. Arquitetura Zero Trust Offline

| Requisito | Implementação | Camada |
|---|---|---|
| Device Fingerprint pré-homologado | `EdgeEscrowEngine.homologateDevice` — fingerprint `LOWDATAESC-EDGE-V1:` + hex 32–64; operação de dispositivo não homologado é **sempre rejeitada**, inclusive offline | Camada 2 |
| Token pré-autorizado de janela curta | TOTP RFC-6238-like HMAC-SHA256, passo de 30 s, janela ±1 step + teto de deriva de relógio (comparação `timingSafeEqual`) | Camada 2 (HSM offline simulado por chave simétrica por dispositivo) |
| Limites de risco offline | teto por operação, teto acumulado por janela por tenant, saldo segregado e **teto de exposição por conta escrow** | Camada 5 |
| Liquidez segregada em Escrow | ledger local débito/crédito por conta com teto configurado (`escrowCeilingsCents`); operação debita a conta segregada e credita `ESCROW:SETTLEMENT:OFFLINE` | Camada 6 |
| Assinatura local da operação | recibo assinado com HMAC-SHA256 (chave HSM do dispositivo) sobre material canônico; verificável offline via `verifyReceiptSignature` | Camada 2 |
| Conservação de centavos | aritmética inteira; invariante `Σ saldos === créditos − débitos` verificada a qualquer momento (`conservationCheck`) | Invariantes |

**Nenhuma operação offline ignora Zero Trust:** sem dispositivo homologado, sem TOTP válido na janela curta, acima do teto por operação, acima do teto de janela ou acima do teto de liquidez segregada → rejeição imediata (contabilizada em `edge_escrow_operations_rejected_total{reason=...}`).

---

## 4. Rendimentos do Pool em Janela Offline

`PoolYieldAccumulator` apura o rendimento diário do pool de liquidez sem depender do core:

1. **Relógio monotônico assinado** (`SignedMonotonicClock`): `nowMs()` nunca retrocede mesmo se o relógio de parede saltar; índice de dia (`dayIndex`) ancorado em época fixa; checkpoint assinado SHA-256 verificável (`verifyCheckpoint` rejeita retrocesso/alteração).
2. **Proof-of-Relay / Telemetry Attestation** (`PORv1`): cada amostra de relay de pacotes é acumulada por dia; a atestação encadeia `sha256(PORv1 | deviceId | dayIndex | packets | bytes | attestationHash do dia anterior)` — formando uma cadeia diária de prova de processamento satelital.
3. **Apuração idempotente**: `accrueDay()` exige atestação `OK` (≥ `RELAY_MIN_PACKETS_PER_DAY` pacotes relayados no dia). O rendimento é `floor(principal × dailyRateBps / 10000)` em inteiros (BigInt intermediário). Reapurar o mesmo `dayIndex` retorna o settlement existente (`reused: true`) — **sem dupla contagem na reconexão**.
4. Dias sem relay suficiente ficam **adiados** (`deferredDays`), nunca liquidados sem prova.

---

## 5. Journal Append-Only e Sincronização Idempotente

`OfflineJournal` (`sync-journal.ts`):

- Entradas `append-only` encadeadas com `hashRecord(prevHash, payload)` do `dividapublica/src/canonical.ts` (C1–C5: chaves ordenadas, inteiros, UTF-8, separador `0x00`, gênesis ancorada) — **compatível com a trilha imutável da plataforma** e com o auditor Rust de SHA-256.
- `verify()` valida toda a cadeia (equivalente a `verifyChain`).

`OfflineSyncQueue` (Saga + Idempotency Keys):

- `enqueue` é idempotente por `idempotencyKey` (`sha256(tenant|operationId|nonce)` via `buildIdempotencyKey`) — re-enfileirar as mesmas entradas não duplica a fila.
- Estados: `PENDING → SYNCING → CONFIRMED`; falha transiente do core mantém `PENDING` com `attempts`/`lastError` (retry limitado por `maxAttempts`) — **sem estado órfão**; compensação explícita via `compensate()` marca `COMPENSATED` e registra `SYNC_ACK` no journal.
- `sync(core)` aplica cada item uma única vez; o core responde `CoreReceipt { receiptHash, coreSequence, duplicate }` — duplicatas são contadas, nunca reaplicadas.
- A cada confirmação/compensação é anexado um registro `SYNC_ACK` ao journal, mantendo a trilha completa offline → core.

---

## 6. Estrutura de Arquivos

```
offline/
├── README.md                              (esta documentação)
├── src/
│   ├── satellite-link-manager.ts          failover multi-link, telemetria, LZW, métricas
│   ├── edge-escrow-engine.ts              Zero Trust offline, TOTP/HSM, limites, escrow local
│   ├── pool-yield-accumulator.ts          rendimento diário, relógio monotônico, Proof-of-Relay
│   └── sync-journal.ts                    journal SHA-256 append-only + fila Saga idempotente
└── tests/
    └── simulate-satellite-failover.ts     simulação E2E das fases A–D
```

---

## 7. Guia de Execução

Pré-requisitos: Node.js ≥ 18 e `npm install` na raiz (devDependencies: `typescript`, `ts-node`, `@types/node` — nenhuma dependência de runtime).

```bash
# simulação E2E completa (fases A–D)
npm run validate:offline
# equivalente:
npx ts-node offline/tests/simulate-satellite-failover.ts

# verificação de tipos do módulo (incluído no tsconfig raiz)
npm run typecheck:engine-whitelabels
```

Saída esperada: `=== 34 verificações OK: failover satelital e contingência offline validados ===` com exit code `0`; qualquer falha lista as verificações e encerra com exit code `1`.

### Integração com o core

- `engine/` e `revenue-share/` consomem os itens sincronizados por `CoreSink` (adaptador a implementar por serviço de liquidação; o mock do E2E demonstra o contrato exatamente-uma-vez por `idempotencyKey`).
- Payloads de rendimento prontos para o core: `createYieldSettlementPayload(settlement)`.
- `canonicalPayload(payload)` serializa qualquer registro no formato canônico C1–C5.

---

## 8. Observabilidade (Prometheus/Grafana)

Cada componente expõe `metricsSnapshot()` (estruturado) e `toPrometheusText()` (exposição text/plain para scrape), já validados no E2E:

| Métrica | Tipo | Fonte |
|---|---|---|
| `offline_link_rtt_ms{link,state}` | gauge | `SatelliteLinkManager` |
| `offline_link_active_rtt_ms{link}` | gauge | `SatelliteLinkManager` |
| `offline_failover_total` | counter | `SatelliteLinkManager` |
| `offline_offline_enter_total` / `offline_offline_exit_total` | counter | `SatelliteLinkManager` |
| `offline_compression_ratio{encoding}` | gauge | `SatelliteLinkManager` |
| `offline_compression_raw_bytes_total` / `offline_compression_wire_bytes_total` | counter | `SatelliteLinkManager` |
| `edge_escrow_operations_processed_total` | counter | `EdgeEscrowEngine` |
| `edge_escrow_operations_rejected_total{reason}` | counter | `EdgeEscrowEngine` |
| `edge_escrow_balance_cents{account}` | gauge | `EdgeEscrowEngine` |
| `edge_escrow_window_exposure_cents{tenant}` | gauge | `EdgeEscrowEngine` |
| `pool_yield_total_cents{pool}` / `pool_yield_principal_cents{pool}` | gauge | `PoolYieldAccumulator` |
| `pool_yield_settled_days` / `pool_yield_deferred_days` | gauge/counter | `PoolYieldAccumulator` |
| `pool_yield_relay_packets_total` | counter | `PoolYieldAccumulator` |
| `offline_sync_queue_depth` / `offline_sync_pending` | gauge | `OfflineSyncQueue` |
| `offline_sync_confirmed_total` / `offline_sync_compensated_total` | gauge | `OfflineSyncQueue` |
| `offline_sync_attempts_total` / `offline_sync_failures_total` | counter | `OfflineSyncQueue` |
| `offline_journal_entries_total` / `offline_journal_chain_ok` | gauge | `OfflineSyncQueue` |

Alertas sugeridos: `offline_offline_enter_total` crescendo (degradação de conectividade), `offline_sync_queue_depth > 0` por mais de X minutos pós-reconexão, `offline_journal_chain_ok == 0` (integridade crítica), `edge_escrow_operations_rejected_total{reason="DEVICE_NOT_HOMOLOGATED"} > 0` (tentativa de dispositivo não homologado em campo).

---

## 9. Cenário de Simulação E2E

`offline/tests/simulate-satellite-failover.ts` executa, em memória e determinístico:

1. **FASE 0** — homologação de dispositivo edge (Camada 2), funding segregado do escrow pool, principal do pool.
2. **FASE A (a)** — telemetria basal dos 4 enlaces; queda abrupta da fibra → comutação para 5G; queda do 5G → comutação para LEO com RTT 28 ms ≤ alvo de 40 ms; transação processada no enlace LEO e registrada no journal store-and-forward.
3. **FASE B** — lote financeiro repetitivo comprimido em LZW (ratio ≈ 0.39) com roundtrip fiel; fallback RAW para payload incomprimível; buffer local de selagem < 2 ms.
4. **FASE C (c)** — blackout total (LEO e MEO DOWN) → `OFFLINE_LOCAL`; 3 operações processadas offline com TOTP + assinatura HSM; negativos: dispositivo não homologado, TOTP inválido, teto por operação (Camada 5), teto de liquidez segregada (Camada 6); conservação de centavos; 2 dias de rendimento do pool com Proof-of-Relay; dupla apuração sem dupla contagem; dia sem relay adiado; cadeia SHA-256 íntegra; checkpoint do relógio monotônico verificável.
5. **FASE D (d)** — reconexão LEO (`OFFLINE_EXIT`); enfileiramento idempotente do journal; sincronização com o core confirmando 6 itens (4 operações + 2 rendimentos); segunda sincronização sem nenhuma reaplicação; cada chave de idempotência presente exatamente uma vez no core; falha transiente mantém item `PENDING` (Saga); integridade final da cadeia e conservação patrimonial global; snapshot Prometheus.

---

## 10. Invariantes Garantidas

| # | Invariante | Onde |
|---|---|---|
| INV-O1 | `Σ saldos locais === Σ créditos − Σ débitos` (nenhum centavo criado/destruído localmente) | `EdgeEscrowEngine.conservationCheck` |
| INV-O2 | Toda quantia é inteira não negativa em centavos ≤ `MAX_SAFE_INTEGER` | todos os módulos (`assertCents`, `mulDivFloor` com BigInt) |
| INV-O3 | Nenhuma operação sem dispositivo homologado + TOTP na janela curta | `EdgeEscrowEngine.assertZeroTrust` |
| INV-O4 | Exposição offline por conta escrow ≤ teto segregado configurado | `EdgeEscrowEngine.assertRiskLimits` |
| INV-O5 | Um `dayIndex` possui no máximo um settlement de yield | `PoolYieldAccumulator.accrueDay` |
| INV-O6 | Yield só é liquidado com Proof-of-Relay suficiente encadeado ao dia anterior | `PoolYieldAccumulator.attestDay` |
| INV-O7 | Journal: `recordHash === hashRecord(prevHash, payload)` para toda entrada; gênesis ancorada | `OfflineJournal.verify` |
| INV-O8 | Cada `idempotencyKey` é aplicada no core no máximo uma vez | `OfflineSyncQueue.sync` + recibo `duplicate` do core |
| INV-O9 | `nowMs()` do relógio monotônico nunca retrocede | `SignedMonotonicClock.nowMs` |

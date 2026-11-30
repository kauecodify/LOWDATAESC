# 08 — Arquitetura do Motor de Pool de Crédito (Alta Performance & Tempo Real)

## 1. Microsserviços (falha isolada, governança via código)

```
governmentaudit/core-engine        orquestrador de transações em memória (event sourcing)
governmentaudit/rules-compliance   valida retenção BCB + lastro + anti-Ponzi em < 5ms (interceptor)
governmentaudit/realtime-gateway   WebSocket/gRPC para streaming de estado da carteira
governmentaudit/regulatory-apis    conectores assíncronos BCB/CVM/ANBIMA/SISCOAF (filas em background)
```

| Serviço | Função | Regra de ouro |
|---|---|---|
| `lastro-validator-service` | verifica se o crédito existe antes de entrar no pool (NF XML + duplicata JSON + registradoras B3/CERC/TAG) | `nao_encontrado` ou `ja_cedido` → aborta (CB2) |
| `yield-engine-service` | cérebro anti-Ponzi: cron diário cruzando `INFLOW_REAL` × `OUTFLOW_INVESTIDORES` | payout só liberado se `INFLOW_REAL` cobre (CB1/CB6) |
| `escrow-split-service` | contas vinculadas; Pix (API BCB) recebe do devedor direto na conta do fundo e faz o split | dinheiro nunca passa pelo caixa da originadora (CB3) |

## 2. Diagrama de arquitetura de dados

```mermaid
flowchart LR
    ORIG[Originador] -->|duplicata/NF| GW[API Gateway mTLS]
    DEV[Devedor Pix] -->|pagamento| ESC[escrow-split-service]
    GW --> LV[lastro-validator-service]
    LV --> REG[(B3 / CERC / TAG)]
    LV --> SCR[(BCB SCR)]
    GW --> CE[compliance-interceptor\nrules-compliance < 10ms]
    CE -->|evento válido| K[(Kafka/Redpanda\nEvent Sourcing)]
    CE -->|bloqueio| AL[(ALERTA_REGULATORIO\nSISCOAF / Comitê)]
    K --> YE[yield-engine-service]
    K --> ES[core-engine\nestado em memória]
    ES --> R[(Redis\nestado atual da carteira)]
    ES --> S[(ScyllaDB/Cassandra\nhistórico append-only)]
    ES <--> W[engine/ LOWDATAESC\nwaterfall I1-I8 + WORM]
    R --> RT[realtime-gateway]
    RT -->|push < 50ms| WS1[Investidor WebSocket]
    RT --> WS2[Custodiante]
    RT --> WS3[Gestor]
    YE --> RPT[Relatório Origem de Rendimento]
    RPT --> SIN[CVM SIN/SED]
    RPT --> MIF[ANBIMA MIF]
    YE --> STA[BCB STA - retenção]
```

Fluxo do evento (texto): **Evento → Regra `/governmentaudit` (interceptor) → Redis (estado) → WebSocket (push)**. O saldo da carteira **não é recalculado** — é materializado do último evento (event sourcing): leitura em microssegundos.

## 3. Stack de baixa latência

| Camada | Tecnologia | Motivo |
|---|---|---|
| Processamento | **Go** (concorrência leve) ou **Rust** (zero-GC, HFT) | latência de milissegundos com previsibilidade |
| Mensageria | **Apache Kafka / Redpanda** | ingestão em tempo real + event sourcing append-only |
| Estado quente | **Redis** (in-memory) | leitura/escrita da carteira em microssegundos |
| Histórico | **ScyllaDB/Cassandra** | persistência append-only de eventos |
| Cliente↔Servidor | **WebSocket** (dashboard) + **gRPC** (interno) | push < 50 ms; chamadas internas < 10 ms |
| Compliance | `rules-compliance` como **middleware no caminho crítico** | nenhuma transação salva sem validar risco/compliance |

Integração com o ecossistema existente: o core-engine delega waterfall e invariantes I1–I8 ao `engine/` (TypeScript/`FidcWaterfallEngine`) e persiste pela trilha WORM — a governança escrita aqui é a mesma executada lá.

## 4. Pseudocódigo do core — `ProcessarTransacao()`

Concorrência com **lock otimista** (versão do agregado em Redis; retry com backoff em conflito — nenhum lock pessimista no caminho crítico):

```
func ProcessarTransacao(event Event) Result {
    inicio := now()                                  // latency budget total: 10ms

    // 1. DEDUP: idempotency key obrigatória (mesma regra do offline/sync-journal)
    if seen(event.idempotencyKey) { return receitaExistente(event.idempotencyKey) }

    // 2. INTERCEPTOR DE COMPLIANCE (caminho crítico — antes de qualquer gravação)
    verdict := complianceInterceptor.Validate(event) // < 5ms, aritmética inteira em centavos
    //   CB2: lastro registrado na registradora? cache Redis do recebível; ausente = rejeita
    //   CB4: retenção >= minRetentionBps && holding >= minHoldingDays
    //   CB6: origem do payout == INFLOW_REAL (aportes nunca financiam rendimento)
    //   CB3: destino do caixa ∈ lista aprovada da conta escrow
    if verdict.bloqueado {
        emitir(ALERTA_REGULATORIO{verdict.breakerId, payloadSISCOAF})
        registrarWorm(verdict)                       // bloqueio também é auditado
        return REJEITADO(verdict)
    }

    // 3. ESTADO OTIMISTA: ler versão atual do agregado
    agg := redis.Get("pool:" + event.fundId)         // microssegundos
    novoAgg := aplicar(event, agg)                   // waterfall, split, conservação I1-I6

    // 4. CAS + PERSISTÊNCIA
    ok := redis.Cas("pool:" + event.fundId, agg.version, novoAgg)   // lock otimista
    if !ok { return ProcessarTransacao(event) }      // retry com backoff curto
    kafka.Produce(event)                             // event sourcing assíncrono
    scylla.Append(event)                             // histórico append-only

    // 5. REALTIME: push a todos os participantes < 50ms
    websocket.Publish("portfolio_updates_" + event.fundId, PortfolioUpdated{
        fundId: event.fundId, metrics: novoAgg.metrics,
        latencyMs: elapsedMs(inicio),
    })
    return CONFIRMADO(novoAgg)
}
```

## 5. Payload do WebSocket (canal `portfolio_updates_{id_fundo}`)

```json
{
  "event": "PORTFOLIO_UPDATED",
  "timestamp": 1732992000000,
  "fund_id": "fidc_xyz",
  "metrics": { "total_assets": 1500000.00, "real_yield_today": 450.00 },
  "latency_ms": 12
}
```

Cada amortização de crédito processada atualiza o Redis e é empurrada via WebSocket a todos os clientes conectados em menos de 50 ms. Em janela offline (módulo `offline/`), o estado é apurado localmente e reconciliado por sync idempotente quando o enlace volta — os eventos carregam as mesmas idempotency keys.

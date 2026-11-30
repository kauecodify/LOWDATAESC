# 06 — Regras de Bloqueio Automático do Sistema (Circuit Breakers)

Fonte única de verdade machine-readable: [`rules/regras_circuit_breaker.json`](../rules/regras_circuit_breaker.json). O motor carrega este arquivo na inicialização; qualquer alteração exige ata do Comitê (evento `GOVERNANCE_VIOLATION` caso contrário) e é auditada na trilha WORM.

Todas as travas são avaliadas **antes** da gravação no banco principal — o interceptor de compliance (`src/compliance-interceptor.ts`) roda no caminho crítico com aritmética inteira em centavos e latência alvo < 10 ms.

## CB1 — Trava de Rentabilidade Irreal (anti-Ponzi)

- **Monitor:** `yield-engine-service` (roda a cada ciclo de apuração).
- **Cruza:** `INFLOW_REAL` (juros + amortizações arrecadados dos devedores) × `OUTFLOW_INVESTIDORES` (rendimento distribuído/prometido aos cotistas).
- **Gatilho:** `OUTFLOW > INFLOW_REAL` por **2 ciclos consecutivos** (baseline: 2 meses) → `status: BLOQUEADO_POR_CIRCUIT_BREAKER`.
- **Ação:** congela saques **e** aportes; bloqueia pagamento de rendimentos atípicos (ex.: 50% ao mês); notifica Comitê de Risco; Compliance gera reporte ao SISCOAF/COAF em até 24h com o payload padrão (`docs/09`).
- **Nota:** o excedente `OUTFLOW − INFLOW_REAL` só poderia existir se financiado por novos aportes — exatamente a assinatura de um esquema de retroalimentação.

## CB2 — Trava de Lastro Inexistente

- **Gatilho:** due diligence amostral com **falha > 1%** na comprovação de existência/integridade/titularidade dos recebíveis.
- **Ação:** cessão rejeitada; **carteira inteira devolvida ao originador**; FIDC não compra os ativos; ativos já ingressos são marcados `IMPAIRED` e excluídos da base de remuneração; evento `LASTRO_REJECTED` na trilha.

## CB3 — Trava de Mistura de Caixa (Commingling)

- **Gatilho:** qualquer transferência da conta do FIDC/escrow para conta operacional da originadora ou do gestor (finalidade diversa de despesa aprovada do fundo).
- **Ação:** bloqueio imediato via custodiante (a conta escrow só libera por lista de destino aprovada); evento `COMMINGLING_BLOCK`; notificação a Comitê e CVM em caso de reincidência.

## CB4 — Trava de Retenção de Risco (BCB)

- **Gatilho:** cessão com fatia retida < `minRetentionBps` ou prazo de retenção < `minHoldingDays`, ou retenção estruturada fora de cotas subordinadas.
- **Ação:** cessão travada antes da liquidação; XML de retenção não é gerado; evento `RETENTION_BLOCK`.

## CB5 — Trava de Rentabilidade Fixa Prometida

- **Gatilho:** termo de adesão, campanha ou parâmetro de produto contendo promessa de rentabilidade garantida/fixa.
- **Ação:** registro bloqueado; material escalado ao Compliance; evento `FIXED_YIELD_BLOCK`.

## CB6 — Trava de Aporte Financiando Rendimento

- **Gatilho:** tentativa de liquidar rendimento com origem contábil em saldo de novos aportes (contribuição de aporte para rendimento ≠ R$ 0,00).
- **Ação:** pagamento rejeitado; segregação reforçada (aporte vai integralmente para conta de capital do escrow); evento `YIELD_FROM_CAPITAL_BLOCK`.

## Estados do breaker

```
CLOSED (operação normal)
   │ gatilho detectado
   v
OPEN (bloqueado: saques/aportes congelados, payout suspenso, alertas emitidos)
   │ Comitê + auditoria aprovam retomada (ata na trilha)
   v
HALF_OPEN (operações reprocessadas sob supervisão; qualquer anomalia reabre o breaker)
```

## Latência e observabilidade

- Validação completa das 6 travas: **< 10 ms** (estado em memória/Redis; ver `08`).
- Métricas Prometheus: `compliance_breaker_state{id="CB1"}` (0 closed, 1 half_open, 2 open), `compliance_block_total{id, reason}`, `compliance_check_latency_ms`, `compliance_inflow_real_cents`, `compliance_outflow_yield_cents`.

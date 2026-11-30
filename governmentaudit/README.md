# LOWDATAESC — `governmentaudit/` — Governança, Compliance Regulatório e Motor Anti-Ponzi do Pool de Crédito (FIDC)

Diretório oficial de **governança de negócios, compliance regulatório (BCB/CVM/ANBIMA/COAF) e travas de compliance embutidas em código** para a operação de cessão de carteiras de crédito ao FIDC. Aqui reside o que impede que a plataforma vire um esquema de retroalimentação ("rendimento de 50% pago com aporte de novo cotista"): **nenhuma transação é gravada no core sem passar pelo interceptor de compliance no caminho crítico**.

Princípio central: **rendimento pago aos cotistas só pode ter uma origem — a performance real do lastro (juros e amortizações pagas pelos devedores). Novo aporte de capital é segregado e tem contribuição de rendimento igual a R$ 0,00, sempre.**

## Congruência com a plataforma

Este módulo consome e reforça os invariantes existentes do repositório:

| Componente do repositório | Papel na operação FIDC | Referência em `governmentaudit/` |
|---|---|---|
| `engine/src/treasury/fidc-waterfall-engine.ts` | Waterfall senior/subordinada (COTA_SENIOR, COTA_SUBORDINADA, ESCROW, RESERVA_LIQUIDEZ) — a subordinada absorve deficit antes do senior | `docs/02-politica-retencao-risco-bcb.md` (skin in the game) |
| `engine/src/ledger/invariants.ts` (I1–I8) | Conservação, segregação, tetos de concentração, zero float, dust sub-centavista, WORM íntegro | `rules/regras_circuit_breaker.json` (pré-condições) |
| `engine/src/ledger/worm-audit-trail.ts` | Trilha imutável de auditoria (prevHash/recordHash) | `docs/07-relatorio-origem-rendimento.md` (evidência para CVM) |
| `dividapublica/src/` (Camadas 1–6, canonical SHA-256) | Zero Trust, custódia escrow segregada, split payment D-0 | `docs/03-governanca-comite-sod-auditoria.md` (SoD) |
| `offline/` (edge satelital) | Continuidade da apuração e do monitoramento anti-Ponzi em janela offline, com sync idempotente | `docs/08-arquitetura-motor-microsservicos.md` |
| `revenue-share/` (pool, splitpayments) | Distribuição e ingestão de recebíveis | `api/openapi.yaml` (contratos internos) |

## Estrutura do diretório

```
governmentaudit/
├── README.md                                  (índice e visão geral)
├── docs/
│   ├── 01-operacao-fluxo-passo-a-passo.md     rito obrigatório da cessão (Passos 1–4) e atuação diária
│   ├── 02-politica-retencao-risco-bcb.md      retenção de risco (skin in the game), prazo mínimo, lastro verificável, proibição de rentabilidade fixa
│   ├── 03-governanca-comite-sod-auditoria.md  comitê de risco independente, segregação de funções, auditoria contínua
│   ├── 04-matriz-raci.md                      matriz RACI completa
│   ├── 05-fluxograma-aprovacao-cessao.md      fluxograma de aprovação de cessão de crédito
│   ├── 06-regras-circuit-breaker.md           especificação das travas automáticas (CB1–CB6)
│   ├── 07-relatorio-origem-rendimento.md      relatório mensal de origem de rendimento (cotistas, CVM, ANBIMA)
│   ├── 08-arquitetura-motor-microsservicos.md motor de alta performance: lastro-validator, yield-engine, escrow-split, realtime gateway, stack, pseudocódigo ProcessarTransacao()
│   └── 09-integracao-regulatoria-apis.md      integração BCB (STA/SCR/Pix), CVM (SIN/SED), ANBIMA (MIF), COAF (SISCOAF), matriz de certificados e Vault
├── rules/
│   └── regras_circuit_breaker.json            travas machine-readable consumidas pelo motor (fonte única de verdade)
├── api/
│   ├── openapi.yaml                           contratos REST internos do motor
│   └── proto/pool_engine.proto                contrato gRPC de baixa latência (validação < 10ms)
├── src/
│   └── compliance-interceptor.ts              implementação executável das travas: middleware de compliance no caminho crítico (antes de qualquer gravação no core)
└── tests/
    └── validate-governance.ts                 validação E2E das travas (cenários positivos e negativos)
```

## Como executar

```bash
npm run validate:governance
# equivalente:
npx ts-node governmentaudit/tests/validate-governance.ts

# typecheck inclui governmentaudit/**
npm run typecheck:engine-whitelabels
```

## Resumo das travas (Circuit Breakers) — detalhes em `docs/06`

| ID | Trava | Gatilho | Ação |
|---|---|---|---|
| CB1 | Rentabilidade irreal (anti-Ponzi) | outflow de rendimento > inflow real do lastro por 2 ciclos consecutivos | congela saques/aportes, bloqueia payout, alerta Comitê + SISCOAF |
| CB2 | Lastro inexistente | due diligence amostral com > 1% de falha de comprovação | cessão rejeitada, carteira devolvida ao originador |
| CB3 | Mistura de caixa (commingling) | transferência FIDC → conta operacional da originadora | bloqueio imediato via custodiante |
| CB4 | Retenção de risco BCB | fatia retida < mínimo ou prazo mínimo de retenção não cumprido | cessão ao FIDC travada |
| CB5 | Rentabilidade fixa prometida | material/campanha com garantia de rentabilidade | registro bloqueado e escalado ao Compliance |
| CB6 | Aporte pagando rendimento | rendimento liquidado com saldo de novos aportes | pagamento rejeitado; contribuição de aporte para rendimento é sempre R$ 0,00 |

Cada bloqueio gera evento `COMPLIANCE_BLOCK` na trilha SHA-256 e, quando regulatório, payload de reporte (formato SISCOAF em `docs/09`).

## Supremacia nacional e soberania de dados

A operação é estruturada para **supremacia do marco regulatório brasileiro** sobre qualquer camada tecnológica: (i) lastro registrado em infraestruturas nacionais (B3, CERC, TAG, duplicata escritural); (ii) retenção de risco reportada ao BCB via Sisbacen/STA; (iii) transparência de origem de rendimento reportada à CVM (SIN/SED) e ANBIMA (MIF); (iv) comunicação de operações suspeitas ao COAF em até 24h; (v) dados e trilhas de auditoria hospedados e processados no território nacional, com criptografia e custódia de certificados e-CNPJ A1/A3 em Vault próprio (nunca em código, nunca em ambiente estrangeiro). A tecnologia (escrow, split, trilha imutável) é instrumento de cumprimento — a lei e o Comitê de Risco têm sempre a última palavra.

# BRLIA Engine — Atacado, Tesouraria e Ledger Soberano

Motor em tempo real (*event-driven*, baixa latência) que conecta o servidor core **BRLIA** (`kauecodify/BRLIA`) à infraestrutura soberana do **BRLIA-Sovereign-Cloud** (`kauecodify/BRLIA-Sovereign-Cloud`) para análise de carteiras de crédito em atacado, roteamento de aportes para FIDCs/operações estruturadas e motorização de rendimento (SELIC + CDI) com trilha de auditoria imutável.

**STATUS: SANDBOX / SIMULATION READY** — o enclave soberano roda em modo sintético in-process (`SANDBOX_SYNTHETIC`) até a homologação bilateral; produção (`PRODUCTION`) exige mTLS + `SOVEREIGN_CLOUD_ENDPOINT` reais.

---

## Arquitetura

```text
engine/src/
├── bridge/
│   ├── sovereign-tunnel.ts       # mTLS + HMAC-SHA256 BRLIA ↔ BRLIA-Sovereign-Cloud
│   └── telemetry-emitter.ts      # métricas/hashes/eventos em lotes encadeados
├── wholesale/
│   ├── portfolio-analyzer.ts     # risco, concentração, rating, prazo (LGPD pseudonimizado)
│   └── sector-allocator.ts       # alocação setorial + tetos + redirecionamento automático
├── treasury/
│   ├── selic-cdi-accrual.ts      # 100% CDI / SELIC + spread, base 252, aritmética inteira
│   └── fidc-waterfall-engine.ts  # Cota Sênior / Subordinada / Escrow / Reserva
├── ledger/
│   ├── money.ts                  # bigint centavos + micro-frações 10^-8
│   ├── canonical.ts              # JSON canônico determinístico + SHA-256/HMAC
│   ├── invariants.ts             # I1–I8 + Circuit Breaker
│   └── worm-audit-trail.ts       # cadeia SHA-256 append-only (WORM)
├── demo/wholesale-flow.ts        # npm run demo:wholesale-flow
└── index.ts                      # orquestrador BrliaWholesaleEngine
```

### Fluxo wholesale end-to-end

1. **Ingestão** — adapter whitelabel captura a carteira (`ingestReceivablesBatch`).
2. **Análise** — `PortfolioAnalyzer` classifica por setor (Agro, Autopeças, Varejo, Saúde, Logística, Tecnologia B2B), prazo (30–180 dias), sacado e score de risco (0–1000). O sacado é **pseudonimizado com HMAC-SHA256** (LGPD-by-design); PII nunca sai do servidor core.
3. **Validação soberana** — `SovereignTunnel` envia o payload pseudonimizado ao enclave (HMAC-SHA256 + mTLS em `PRODUCTION`; enclave sintético em `SANDBOX_SYNTHETIC`) e recebe a decisão Zero Trust assinada.
4. **Alocação setorial** — `SectorAllocator` aplica tetos de **20% por originador/sacado** e **30% por setor** sobre o PL do pool; ao atingir teto/piso de risco, o fluxo é **redirecionado automaticamente**: `COTA_SENIOR → COTA_SUBORDINADA → ESCROW → RESERVA_LIQUIDEZ` (sem intervenção humana).
5. **Waterfall FIDC** — infra fee → growth fee (revshare whitelabel) → Cota Sênior (100% CDI + spread fixo) → Cota Subordinada (excedente; **absorve perdas até o saldo**, déficit remanescente reduz o rendimento da própria Sênior) → Escrow/Reserva.
6. **Invariantes I1–I8** — verificadas **antes e depois** de cada lote; violação dispara **Circuit Breaker** imediato + evento crítico encadeado (`prev_hash + SHA-256`) na trilha WORM.
7. **Trilha WORM + telemetria** — todo evento gravado append-only com encadeamento criptográfico; telemetria em lotes encadeados por hash.

---

## Aritmética monetária (zero float)

| Grandeza | Tipo | Escala |
|---|---|---|
| Valor monetário | `bigint` (`Cents`) | centavos inteiros |
| Fator diário SELIC/CDI | `bigint` (`Micros`) | 10⁻⁸ |
| Participação/concentração | `bigint` | bps (base 10.000) |
| Dust | `bigint` (`Micros`) | micros de centavo (< 1 centavo) |

- Fator diário geométrico `(1 + taxa)^(1/252)` calculado por **raiz 252-ésima inteira** (busca binária em `bigint`) — nenhum float em nenhuma etapa.
- Capitalização de `n` dias: `floor(principal · fatorⁿ / 10^(8n))`, resíduo rastreado no **dust ledger** e convertido (sweep) para o escrow ao atingir 1 centavo inteiro.

## Invariantes formais

| ID | Enunciado |
|---|---|
| I1 | Σ(Aportes Alocados) + Dust == Valor Total Recebido |
| I2 | Cota Sênior + Cota Subordinada + Caixa Escrow (+ Reserva de Liquidez, sub-conta do caixa) == Patrimônio Líquido do Pool (conta independente do estado) |
| I3 | Nenhum saldo negativo |
| I4 | Nenhum teto setorial/originador/sacado violado (somente cotas de FIDC contam como exposição) |
| I5 | Σ pagamentos do waterfall == arrecadação bruta do pool |
| I6 | Zero float — todos os valores monetários são inteiros `bigint` |
| I7 | Dust estritamente sub-centavista (< 1 centavo por ledger) |
| I8 | Cadeia WORM íntegra (`prevHash` + `recordHash` verificam) |

## Configuração (variáveis de ambiente)

| Variável | Modo | Descrição |
|---|---|---|
| `SOVEREIGN_MODE` | ambos | `SANDBOX_SYNTHETIC` (default) \| `PRODUCTION` |
| `SOVEREIGN_CLOUD_ENDPOINT` | PRODUCTION | endpoint HTTPS do enclave (adapters Go: hsm/ceph/datacenter) |
| `SOVEREIGN_HMAC_KEY` | ambos | chave simétrica HMAC-SHA256 do envelope |
| `SOVEREIGN_TLS_CERT` / `SOVEREIGN_TLS_KEY` / `SOVEREIGN_TLS_CA` | PRODUCTION | certificado mTLS |
| `SOVEREIGN_MAX_RISK_SCORE` | sandbox | piso de risco aceito pelo enclave (default 600) |
| `BRLIA_PSEUDO_SALT` | ambos | salt de pseudonimização LGPD |

## Comandos

```bash
npm run demo:wholesale-flow   # fluxo wholesale end-to-end (carteira multi-setorial sintética)
npm run test:engine           # testes e2e + validação das 8 invariantes
npm run typecheck:engine-whitelabels
```

## Integração BRLIA ↔ Sovereign-Cloud

- **Envelope**: `{version, msgId, timestamp, payloadHash, hmac, mode}`; `payloadHash = SHA-256(payload canônico)`; `hmac = HMAC-SHA256(key, payload)`.
- **Idempotência** por `msgId`; resposta do enclave verificada por HMAC antes de tocar o ledger.
- **Contrato compatível** com os adapters Go do Sovereign-Cloud (`hsm/`, `ceph/`, `datacenter/`, `kubernetes/`): o túnel publica eventos de política e telemetria; persistência WORM replicável para storage imutável via `wormPath`.

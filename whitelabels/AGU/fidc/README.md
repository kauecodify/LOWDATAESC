# MANUAL TÉCNICO
## Aplicação no Data Center Soberano AGU e Atrelamento ao FIDC — LOWDATAESC

| Campo | Valor |
|---|---|
| **Documento** | Manual Técnico de Aplicação em Data Center e Atrelamento ao FIDC |
| **Escopo** | Whitelabel AGU (`whitelabels/AGU/`) do LOWDATAESC |
| **Versão** | 1.0 |
| **Data** | Dezembro de 2026 |
| **Ambiente** | Data Center Soberano AGU — air-gapped híbrido (`DC-AGU-BRASILIA-01`) |
| **Público-alvo** | Operadores de TI soberana, engenheiros DevSecOps, tesouraria e auditores |
| **Classificação** | Uso interno — ambiente de simulação, sem efeitos no mercado |

---

## 1. OBJETIVO

Este manual define, de forma normativa, **(I)** o procedimento de aplicação (deploy) da plataforma LOWDATAESC/AGU no Data Center Soberano e **(II)** o procedimento de atrelamento do pool de escrow AGU ao **FIDC**, por meio do waterfall de cotas do motor `engine/src/treasury/fidc-waterfall-engine.ts`.

## 2. CONVENÇÕES E UNIDADES

| Convenção | Definição |
|---|---|
| Centavos | Valor monetário em inteiro `bigint` de centavos (R$ 1,00 = `100n`). Proibido float. |
| Micros | Micro-fração 10⁻⁸ de centavo (`MICRO_SCALE = 100_000_000n`). Taxa anual em micros: 10,40% a.a. = `micros(10_400_000n)`. |
| bps | Basis points inteiros (1 bps = 0,01%). Políticas de split somam obrigatoriamente 10.000 bps. |
| WORM | Write Once, Read Many — Object Lock modo COMPLIANCE, 7 anos, sem API de remoção. |
| RPO/RTO | Objetivo de perda/recuperação de dados. Exigência do cenário: **RPO 0** (replicação síncrona), RTO 15 min. |
| Fail-closed | Desvio de política **bloqueia** a operação; nenhuma execução parcial. |

## 3. PRÉ-REQUISITOS DE APLICAÇÃO NO DATA CENTER

### 3.1 Infraestrutura mínima

| Componente | Especificação |
|---|---|
| Hipervisor | libvirt local (Ubuntu 22.04 LTS), rede `agu-sovereign-net` (`mode=none`, sem rota default para internet) |
| Control plane K8s | 3 nós (32 GB RAM / 8 vCPU / 200 GiB cada) |
| Armazenamento (OSD) | ≥ 6 nós de 4 TiB (Ceph/MinIO; planejador valida headroom de 30%) |
| Aplicação | 4 nós (64 GB RAM / 32 vCPU) |
| IA (GPU) | Nós com passthrough PCI de GPU, 1 TiB RAM, sem egress de internet |
| DNS | Resolver soberano interno em 10.66.0.10 (único DNS permitido) |

### 3.2 Software no nó de gestão

- Node.js 22 LTS + npm 10+;
- Docker Engine 24+ com plugin compose;
- OpenTofu ≥ 1.6; kubectl;
- Repositório LOWDATAESC clonado localmente.

### 3.3 Segredos (obrigatório antes de qualquer procedimento)

Criar em `whitelabels/AGU/infrastructure/secrets/`, permissão `0600`, **nunca versionar**:

- `pg_password.txt` — senha do PostgreSQL;
- `grafana_admin.txt` — senha do Grafana;
- credenciais MinIO (variáveis `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`).

## 4. PROCEDIMENTO DE APLICAÇÃO NO DATA CENTER

Executar as etapas **nesta ordem exata**. Uma etapa só inicia após o aceite da anterior.

### ETAPA 1 — Provisão física e armazenamento imutável (OpenTofu)

```bash
cd whitelabels/AGU/infrastructure/tofu
tofu init
tofu plan      # conferir: rede sem gateway externo, buckets Object Lock COMPLIANCE 2555d
tofu apply
```

Aceite: rede `agu-sovereign-net` sem uplink externo; buckets `lowdataesc-agu-audit-worm` e `lowdataesc-agu-sigilo-justica` com retenção `COMPLIANCE/2555d`.

### ETAPA 2 — Política de rede Zero-Trust (Kubernetes)

```bash
kubectl apply -f whitelabels/AGU/infrastructure/k8s/networkpolicy-ai-egress-deny.yaml
```

Aceite: default-deny de ingress+egress em `agu-ai-soberana`; allowlist somente DNS interno (53), Milvus (19530) e vLLM intra-zona (8000).

### ETAPA 3 — Stack de dados air-gapped

```bash
cd whitelabels/AGU/infrastructure
docker compose -f docker-compose.airgap.yml --profile ia up -d
```

Aceite: PostgreSQL com `synchronous_commit=on` e `synchronous_standby_names` (RPO 0); MinIO com retenção WORM aplicada (`mc retention info`); vLLM com `HF_HUB_OFFLINE=1` e telemetria desativada.

### ETAPA 4 — Validação da aplicação

```bash
npm install
npm run typecheck   # sem erros
npm run test:agu    # VALIDACAO AGU: 26/26 validacoes OK
npm run test:all    # INMETRO + NEMOTRON + AGU, exit code 0
```

**Trava:** se qualquer validação falhar, não avançar. O plano de controle é fail-closed.

### ETAPA 5 — Ativação da motorização de controle e do DR

1. Despachar `policy.verify` — resultado obrigatório: `compliant: true`.
2. Registrar saúde dos sites: `replicationLagSeconds = 0`, quorum completo, `witnessOnline = true`.
3. Confirmar sincronização do vault air-gapped (`VAULT-AGU-AIRGAP-01`) fora do ambiente principal.
4. Registrar o hash do commit e o resultado no registro de liberação (release).

## 5. ATRELAMENTO AO FIDC

### 5.1 Arquitetura do atrelamento

O FIDC consome **apenas o excedente apurado** nos pools AGU. O fluxo de amortização da dívida pública (escrow → baixa D-0 em LFT) **nunca entra no FIDC**.

```text
Split Payment D-0 (EC 132)
   └─> escrow AGU (Camada 6, WORM)                    <- 100% alocado, conservação exata
         ├─> amortização da dívida pública (LFT)      <- segregado; não atrelado
         └─> POOL-AGU-AMORT-LFT (accrual diário)
               └─> EXCEDENTE ──INFLOW──> FIDC waterfall
                      ├─ infraFee (bps)      -> ESCROW operacional
                      ├─ growthFee (bps)     -> ESCROW operacional
                      ├─ senior 100% CDI+spr -> COTA_SENIOR
                      ├─ excedente residual  -> COTA_SUBORDINADA (primeira perda)
                      └─ dust sweep (≥1 ct)  -> ESCROW operacional
```

### 5.2 Mapeamento de veículos

| Veículo do FIDC | Origem na AGU | Regra normativa |
|---|---|---|
| `COTA_SENIOR` | Cotista sênior do FIDC | 100% CDI + spread fixo; remuneração prioritária (pro-rata die, base 252) |
| `COTA_SUBORDINADA` | Excedente do `POOL-AGU-AMORT-LFT` após meta de amortização | Recebe o residual; **absorve a primeira perda** (até o próprio saldo) |
| `ESCROW` | `infraFeeBps` + `growthFeeBps` + sweep de dust | Caixa operacional da plataforma |
| `RESERVA_LIQUIDEZ` | Fração fixa de política | Colchão de saques; nunca aportada ao risco |

### 5.3 Configuração do waterfall (código real do repositório)

```ts
import {
  FidcWaterfallEngine,
  WaterfallState,
  WaterfallResult,
} from '../../../engine/src/treasury/fidc-waterfall-engine';
import { defaultSandboxRates } from '../../../engine/src/treasury/selic-cdi-accrual';
import { cents, micros } from '../../../engine/src/ledger/money';

const engine = new FidcWaterfallEngine({
  rates: defaultSandboxRates(), // SANDBOX: CDI 10,40% a.a., SELIC 10,75% a.a.
  seniorSpreadBps: 20n,         // spread fixo da sênior
  infraFeeBps: 30n,             // custódia/escrow: 0,30% do rendimento bruto
  growthFeeBps: 10n,            // revenue share whitelabel: 0,10% do rendimento bruto
  businessDays: 1,              // waterfall diário (base 252 dias úteis)
});

const state: WaterfallState = {
  cotaSeniorCents: cents(0n),
  cotaSubordinadaCents: cents(0n),
  escrowCents: cents(0n),
  reservaLiquidezCents: cents(0n),
  dustMicros: micros(0n),
};
```

**Norma de taxas:** `defaultSandboxRates()` é proibido em produção. Substituir por taxas oficiais (CETIP/ANBIMA) fornecidas via variável de ambiente e registradas no manifesto do tenant.

### 5.4 Procedimento operacional diário (ordem exata)

1. **Cruzamento e roteamento** — executar `crossDebtFiscal` e depositar a alocação anual no escrow (`escrow.routeYearAllocation`). Verificar `exactMatch` e conservação do estoque.
2. **Funding do pool** — `pools.fundFromEscrow(...)` consolida o saldo do escrow de amortização no `POOL-AGU-AMORT-LFT`.
3. **Settlement do pool** — `pools.settleDaily(poolId, dayIndex)` com `dayIndex` estritamente crescente (replay é rejeitado com `DAY_REPLAY`).
4. **Apuração do excedente aportável** — excedente = saldo do pool − meta de amortização do dia. Somente o excedente segue ao FIDC.
5. **Aporte ao FIDC** — `engine.applyInflow(state, { inflowCents: cents(excedenteCents), vehicle: 'COTA_SUBORDINADA', sourcePartner: 'AGU-POOL-AMORT-LFT', batchId: 'AGU-' + diaIso })`. O `batchId` é estável por dia (idempotência).
6. **Waterfall** — `engine.runWaterfall(aporte.state, aporte.event.batchId)`; persistir `stateAfter` no PostgreSQL da zona DADOS_SIGILOSOS.
7. **Trilha WORM** — gravar cada evento (`INFLOW`, `INFRA_FEE`, `GROWTH_FEE`, `SENIOR_YIELD`, `SUBORDINATED_YIELD`, `RISK_ABSORPTION`) na cadeia de auditoria do tenant.
8. **Fechamento** — verificar invariante I2 e rodar `audit.verify`. Divergência bloqueia o dia (fail-closed).

```ts
// (8) Verificação de conservação antes de fechar o dia
assert(FidcWaterfallEngine.patrimonioLiquido(resultado.stateAfter)
  === FidcWaterfallEngine.patrimonioLiquido(state));
```

### 5.5 Invariantes obrigatórias

| Invariante | Enunciado | Verificação |
|---|---|---|
| **I2 (PL)** | `COTA_SENIOR + COTA_SUBORDINADA + ESCROW == PL` | Antes e depois de cada lote (`FidcWaterfallEngine.patrimonioLiquido`) |
| **I3 (saldo)** | Nunca há saldo negativo: déficit da sênior é absorvido pela subordinada até o saldo; o remanescente reduz o rendimento da própria sênior | Evento `RISK_ABSORPTION` |
| **I5 (waterfall)** | Ordem: infra fee → growth fee → sênior → subordinada → escrow/reserva; nada é criado nem destruído | `runWaterfall` + eventos WORM |
| **I7 (dust)** | Frações < 1 centavo acumulam no dust ledger e são convertidas (sweep) para o escrow ao atingir 1 centavo | `dustSweptCents` no resultado |

### 5.6 Normas de segregação

- **N1:** o fluxo de amortização da dívida pública é intocável pelo FIDC — somente excedente apurado é aportável.
- **N2:** `seniorSpreadBps`, `infraFeeBps` e `growthFeeBps` incidem exclusivamente sobre o **rendimento bruto**; nunca sobre o principal.
- **N3:** aportes são idempotentes por `batchId`; reprocessamento não duplica `INFLOW`.
- **N4:** todo evento do waterfall é hash-encadeado na trilha WORM; sem API de remoção.

## 6. VERIFICAÇÃO E ACEITE

| # | Verificação | Critério de aceite | Comando/Método |
|---|---|---|---|
| V1 | Validação e2e | 26/26 OK, exit 0 | `npm run test:agu` |
| V2 | Suíte completa | exit 0 | `npm run test:all` |
| V3 | RPO do DR | `replicationLagSeconds == 0` | `reportHealth` / `failover.snapshot()` |
| V4 | WORM | retenção `COMPLIANCE/2555d` | `mc retention info` |
| V5 | Egress da zona IA | 0 violações em 60 s | probe de egress (policy `AGU-SOV-001`) |
| V6 | Auditoria | cadeias 100% íntegras | `control.verifyAuditChains()` |
| V7 | Escrow/pools | conservação exata | `control.verifyEscrowAndPools()` |
| V8 | Waterfall | invariante I2 satisfeita | `patrimonioLiquido()` antes/depois |

## 7. SOLUÇÃO DE PROBLEMAS

| Sintoma | Causa provável | Correção |
|---|---|---|
| `SovereigntyViolationError` no boot | Manifesto alterado (air-gap, WORM, HSM, RPO) | Restaurar `config/agu.manifest.json` versionado; registrar desvio na auditoria |
| `RBAC_DENIED` ao despachar | Papel sem permissão para a ação | Usar papel adequado (ex.: `ANALISTA_DADOS_SOBERANOS` para cross/escrow) |
| `WHITELIST_DENIED` no cruzamento | Título/operação fora da whitelist do tenant | Usar apenas títulos da `bondsWhitelist` (ex.: `BRSTNCLF1RC4`) |
| `DAY_REPLAY` no pool | Settlement repetido para o mesmo `dayIndex` | Avançar o `dayIndex`; nunca reprocessar dia liquidado |
| `RPO_BREACH` no failover | Replicação assíncrona (lag > 0 s) | Restaurar replicação síncrona antes de promover o secundário |
| `WATERFALL_ERROR: veículo desconhecido` | `vehicle` fora do enum `FidcVehicle` | Usar apenas `COTA_SENIOR`, `COTA_SUBORDINADA`, `ESCROW`, `RESERVA_LIQUIDEZ` |
| Déficit recorrente da sênior | Spread/fees acima do rendimento bruto | Revisar `seniorSpreadBps`/fees em política; subordinada absorve a primeira perda por desenho |
| Stack não sobe (compose) | Secrets ausentes | Criar `secrets/pg_password.txt` e `secrets/grafana_admin.txt` antes do `up` |

## 8. REFERÊNCIAS CRUZADAS

| Artefato | Localização |
|---|---|
| Arquitetura da whitelabel | `whitelabels/AGU/README.md` |
| Plano executivo (5 módulos) | `whitelabels/AGU/docs/PLANO-SOVERANIA-AGU.md` |
| Manifesto de configuração | `whitelabels/AGU/config/agu.manifest.json` |
| API do plano de controle | `whitelabels/AGU/schemas/agu-openapi.yaml` |
| Manual de instalação (PDF) | `whitelabels/AGU/manual/MANUAL-INSTALACAO-OPERACAO-AGU.pdf` |
| Waterfall FIDC | `engine/src/treasury/fidc-waterfall-engine.ts` |
| Accrual CDI/SELIC | `engine/src/treasury/selic-cdi-accrual.ts` |
| Split Payment B2G | `dividapublica/README.md` |
| Validação e2e AGU | `whitelabels/AGU/tests/validate-agu.ts` (`npm run test:agu`) |

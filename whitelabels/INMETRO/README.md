# whitelabels/INMETRO — Plano de Controle & Orquestração Central (TradeTech/RegTech/ESG)

Plano de controle único da infraestrutura total LOWDATAESC: **tenants white-label, RBAC, feature flags, temas, schemas, políticas Low-Data, conectores regulatórios e motores** são geridos, validados e despachados daqui — sem duplicação entre instâncias.

Deploy de referência: https://lowdataesc.vercel.app

## Estrutura

```text
whitelabels/INMETRO/
├── config/
│   └── tenants.manifest.json        # fonte única de verdade (4 tenants white-label)
├── registry/
│   ├── types.ts                     # TenantConfig, TenantContext, TenantTheme, módulos, roles
│   ├── tenant-registry.ts           # resolução por slug/domínio customizado + tema CSS variables
│   ├── rbac.ts                      # 6 perfis granulares + assertAllowed centralizado
│   └── equivalence-registry.ts      # motor de equivalência normativa (ABNT/SGT-3/ISO/UE)
├── policies/
│   └── data-minimization.policy.json # Low-Data: campos nunca exportados, atestação-only
├── schemas/
│   ├── schema.sql                   # Postgres/Supabase: RLS por tenant_id + audit append-only
│   ├── dpp.schema.json              # JSON Schema do Passaporte Digital (ESPR-ready)
│   └── openapi.yaml                 # OpenAPI 3.1 (API First + webhooks)
├── integrations/
│   ├── connectors.ts                # ingestão determinística OMC TBT / SGT-3 / CBAM / EUDR / ESPR
│   └── early-warning.ts             # cruzamento NCM × notificações + dashboard por cadeia
├── engines/
│   ├── legal-triage.ts              # classificador TBT (3 classes) + gerador de dossiê
│   ├── dpp.ts                       # emissor/verificador DPP (SHA-256/Merkle/HMAC, low-data)
│   ├── tax-impact.ts                # simulador EC 132/2023 (CBS/IBS/IS) × CBAM/EUDR
│   ├── greenwashing.ts              # score de risco + ordens de inspeção (IPEM-SP)
│   └── esg-api.ts                   # dataset XBRL-like auditável (B3 / CVM Res. 193)
├── runtime/
│   ├── orchestrator.ts              # despacho único: tenant → flag → RBAC → motor → auditoria
│   ├── tenant-middleware.ts         # resolução white-label multi-tenant (adaptador Next.js)
│   └── audit-chain.ts               # cadeia WORM append-only por tenant (SHA-256 encadeado)
├── ui/                              # componentes Next.js para /app/[tenant]/ (tsx)
└── tests/validate-inmetro.ts        # validação e2e (21 checks)
```

## Os 4 tenants white-label (manifest)

| Slug | Perfil | Módulos |
|---|---|---|
| `inmetro-sgt3` | REGULADOR | todos os 6 |
| `fiesp-derex` | ENTIDADE_CLASSE | Inteligência, Defesa TBT, DPP, EC 132 |
| `ipem-sp-vigilancia` | REGULADOR | Inteligência, Greenwashing, DPP |
| `corporate-b3` | MERCADO_CAPITAIS | DPP, EC 132, ESG B3 |

Domínios customizados (`sgt3.inmetro.gov.br`, `derex.com.br`, `fiscalizacao.ipem.sp.gov.br`, `esg.dominio-cliente.com.br`) resolvem tenant + tema (CSS variables) instantaneamente.

## RBAC (6 perfis)

`ADMIN_TENANT` · `REGULADOR_INMETRO_IPEM` · `ANALISTA_DEFESA_COMERCIAL` · `EXPORTADOR_CORPORATIVO` · `AUDITOR_OAC` · `INVESTIDOR_READONLY` — matriz completa em `registry/rbac.ts`, enforcement central no orquestrador.

## Ordem de execução do orquestrador (ponto único de despacho)

1. `TenantRegistry.resolveContext(slug)` — manifest declarativo + hash de config;
2. módulo contratado (`PlatformModule`) e feature flag granular do manifest;
3. `assertAllowed(tenant, role, permission)` (RBAC);
4. motor especializado (triagem TBT, DPP, EC 132, greenwashing, ESG);
5. `TenantAuditChain.append()` — registro append-only encadeado por SHA-256.

## Princípio Low-Data (política `LOWDATA-MIN-001`)

Fórmulas químicas, custos unitários e fornecedores primários **nunca** saem do tenant em texto claro. Tornam-se folhas SHA-256 de uma Merkle Tree; o DPP publica apenas `merkleRoot`, atestações booleanas/scores e assinatura HMAC-SHA-256 por tenant. Terceiros (UE, IPEM-SP, investidores B3) verificam provas sem acesso ao dado bruto.

## EC 132/2023 (LC 214/2025) implementado

2026 ano-teste (CBS 0,9% + IBS 0,1%) · 2027 CBS plena 8,8% + IS · 2029–2032 transição ICMS/ISS→IBS (fator n/10, IBS ref. 17,7%) · 2033 IBS integral. Somado a CBAM (emissões × ETS × câmbio), custo de não-conformidade (multa + rejeição de carga) e ganho Mercosul-UE (redução tarifária). Chave NF-e Ready vincula selo INMETRO/ISO válido à redução do IS (GATT Art. III) com `evidence_hash` auditável.

## Execução

```bash
npm run test:inmetro          # validação e2e (21 checks)
npm run typecheck:engine-whitelabels
```

## Integração Next.js (`/app/[tenant]/...`)

- `runtime/tenant-middleware.ts` → `nextTenantMiddlewareResponse(registry, { host, pathTenantSlug })` injeta `x-lowdataesc-tenant` e o tema em headers;
- `ui/DashboardShell.tsx` → shell executivo com seletor de perfil (Exportadora / FIESP-DEREX / INMETRO-IPEM / B3-Investidor) e preview white-label instantâneo;
- `ui/RegulatoryAlertsTable.tsx` → matriz de risco regulatório com exportação CSV/JSON/PDF.

Status: **SANDBOX / SIMULATION READY** — conectores sintéticos determinísticos (LCG, sem `Math.random`); tráfego real exige `status: "homologated"` no manifest e `LOWDATAESC_DPP_SIGNING_KEY_*` por tenant.

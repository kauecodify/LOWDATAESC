# BRLIA Whitelabels — 30 Parceiros + Growth Marketing B2B

Camada de integração whitelabel do ecossistema BRLIA: **30 parceiros em 4 grupos**, porta hexagonal única, registro declarativo e **Growth Engine** programável (atribuição, revenue share, rebate de spread, webhooks, sandbox co-branded).

**STATUS: todos os conectores externos em `SANDBOX` / SIMULATION READY** — mocks realistas e determinísticos (LCG, sem `Math.random`), com estrutura de SDK/REST pronta para homologação bilateral com cada instituição. Tráfego real exige `status: "homologated"` no manifest.

---

## Estrutura

```text
whitelabels/
├── src/
│   ├── core/
│   │   ├── adapter-interface.ts   # Porta hexagonal: IWhitelabelPartnerAdapter (5 métodos)
│   │   ├── partner-registry.ts    # registro central (feature flags, limites, status)
│   │   └── growth-engine.ts       # atribuição, revshare, rebate, webhooks, /simulate
│   ├── adapters/
│   │   ├── base-partner-adapter.ts
│   │   ├── originators/           # Grupo A (11)
│   │   ├── fintechs/              # Grupo B (10)
│   │   ├── supply-chain/          # Grupo C (4)
│   │   └── baas-infra/            # Grupo D (5)
│   └── index.ts
└── config/
    └── partners.manifest.json     # fonte única de verdade (30 parceiros + 3 extensíveis)
```

## Porta hexagonal (`IWhitelabelPartnerAdapter`)

| Método | Função |
|---|---|
| `authenticate()` | OAuth2 / mTLS / API Key (sessão com expiração) |
| `ingestReceivablesBatch(portfolio)` | captação de carteira em atacado (rejeita float) |
| `dispatchSettlement(splitInstruction)` | liquidação Pix/SPI ou conta escrow (conservação validada) |
| `syncFidcAllocation(allocationOrder)` | transmissão de aporte para FIDC/operação estruturada (limite de exposição) |
| `trackGrowthEvent(event)` | conversão, CAC, volume originado, rebate/revenue share |

## Grupos de parceiros

| Grupo | Parceiros |
|---|---|
| **A — Originadores e Operadores de Crédito / FIDCs (11)** | Byx, FAZCred, Finanto, Avelloz Finance, Multiplike, Ouro Preto Investimentos, Ártico Capital, Suno, Raízes Microfinanças, Vivo, Wellhub |
| **B — Fintechs e Plataformas de Distribuição (10)** | Asaas, Neon, PagSeguro, Zé Pagou, Cumbuca, PipeImob, Sky, Nubank, Creditas, Solfácil |
| **C — Supply Chain Finance e Ecossistemas B2B (4)** | Antecipa/CERC, TOTVS, OpenCo, Agrolend |
| **D — BaaS, Custódia, SCD e Bureaus (5)** | QI Tech, Celcoin, Dock, FitBank, Matera |

Extensões reservadas no manifest: **UY3**, **Conlife SCD**, **Serasa Experian** (`status: "reserved"` — adapter bloqueado até implementação).

## Growth Engine

1. **Partner-Led Growth (PLG/B2B)** — `mintOriginationToken(partner, campaign, cohort)` gera chave de origination com atribuição automática de volume (`partner_id`, `campaign_id`, `cohort_id`); todo volume originado é registrado com hash HMAC auditável.
2. **Rebate & Spread Dinâmico** — `evaluateRebate(partner, volumeMensal, inadimplência)`: rebate em **basis points** por tier de volume mensal (escalonado no manifest); inadimplência > 5% suspende o rebate; rebate total = cashback base + tier alcançado.
3. **Co-branded Sandbox & Instant Onboarding** — `simulateWhitelabelYield(partnerSlug, …)` é o núcleo do endpoint `POST /whitelabel/:partnerSlug/simulate`: projeta em tempo real quanto a carteira em atacado do parceiro renderia (SELIC + CDI + giro de antecipação) dentro do ecossistema BRLIA + Sovereign Cloud, em aritmética inteira (bigint centavos/micros).
4. **Webhooks de conversão** — despacho assinado (HMAC-SHA256, header `X-BRLIA-Signature`); em sandbox o payload é registrado para auditoria sem rede.

## Manifest declarativo (`config/partners.manifest.json`)

Por parceiro: `slug`, `name`, `group`, `status` (`sandbox` | `homologated` | `reserved`), `auth` (método + endpoints/scopes/cert env), `sandboxEndpoint`, `growth` (`revShareBps`, `cashbackBps`, `rebateTiers`, `webhookUrl`, `webhookSecretEnv`), `exposureLimitCents` (bigint como string), `capabilities`, `featureFlags`.

## Uso

```ts
import { createWhitelabelRuntime } from './whitelabels/src/index';

const { registry, growth } = createWhitelabelRuntime();
const partner = registry.get('agrolend');            // config declarativa
registry.assertUsable('agrolend');                   // bloqueia reserved/nao-homologado p/ produção

const sim = growth.simulateWhitelabelYield('agrolend', {
  portfolioFaceCents: 99_000_000_00n,                // R$ 990.000,00 em centavos
  anticipationTurns: 2,                              // giro de antecipação
  businessDays: 90,
});
```

## Homologação bilateral (checklist por parceiro)

1. Trocar `status` para `homologated` no manifest após teste de interoperabilidade bilateral.
2. Sobrescrever os hooks REST do `BasePartnerAdapter` (autenticação real + endpoints do `sandboxEndpoint`).
3. Configurar segredos de webhook (`webhookSecretEnv`) e certificados mTLS (env vars do manifest).
4. Validar limites de exposição (`exposureLimitCents`) com a área de risco.

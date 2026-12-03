# whitelabels/AGU — Data Center Soberano AGU (LOWDATAESC B2G)

Whitelabel da **Advocacia-Geral da União** para o LOWDATAESC, modelada sobre o cenário do **Data Center Soberano inaugurado em 01/12/2026** (R$ 176 mi dentro de um pacote de R$ 591 mi em TI 2023–2025): ambiente **air-gapped híbrido** para IA própria sobre dados sigilosos e processos sob segredo de justiça, sustentando o **Sapiens** (2 bi de documentos, 100 mil usuários, 110 mil intimações/dia) com armazenamento distribuído, imutabilidade WORM e DR multi-site.

**Regra de ouro:** `INMETRO` continua sendo a verdade criptográfica (Merkle/HMAC/bigint), `dividapublica` é o motor B2G do Split Payment D-0 e `NEMOTRON` é a camada cognitiva local. A AGU é a **motorização de controle** que administra o cenário: despacho único com RBAC, baseline de soberania fail-closed, escrow segregado, pools, failover RPO 0 e auditoria WORM.

## Estrutura

```text
whitelabels/AGU/
├── config/agu.manifest.json          # fonte única de verdade (sites, zonas, pools, soberania)
├── registry/
│   ├── types.ts                      # papéis AGU, zonas, sites, política de soberania
│   └── rbac.ts                       # RBAC granular + assertSovereignBaseline (fail-closed)
├── engines/
│   ├── debt-fiscal-cross.ts          # CRUZAMENTO: dívida pública (Split D-0/LFT) x reforma fiscal (EC 132)
│   └── sapiens-capacity.ts           # plano de capacidade: WORM, OSD, app nodes, GPU inference
├── escrow/
│   ├── sovereign-escrow.ts           # Camada 6: custódia segregada com trilha WORM encadeada
│   └── sovereign-pool.ts             # pools com accrual diário determinístico (anti-replay)
├── control/
│   ├── control-plane.ts              # MOTORIZAÇÃO DE CONTROLE: despacho único do cenário
│   └── failover.ts                   # máquina de estados multi-site (RPO 0, anti split-brain)
├── policies/sovereign-egress.policy.json  # Zero-Trust: deny-all egress, mTLS, HSM FIPS 140-3
├── infrastructure/
│   ├── tofu/main.tf                  # OpenTofu on-premises (libvirt) + Object Lock COMPLIANCE 7 anos
│   ├── k8s/networkpolicy-ai-egress-deny.yaml  # egress deny-all na zona IA_GPU
│   └── docker-compose.airgap.yml     # stack local air-gapped (Postgres, Redis, MinIO WORM, vLLM)
├── schemas/agu-openapi.yaml
├── docs/PLANO-SOVERANIA-AGU.md       # plano executivo em 5 módulos técnicos
└── tests/validate-agu.ts             # validação e2e determinística (26 checks, sem rede)
```

## Como rodar perfeitamente sem erros

```bash
npm install
npm run test:agu        # validação e2e da whitelabel AGU (26/26)
npm run test:all        # INMETRO + NEMOTRON + AGU
npm run typecheck       # tsc --noEmit (todos os whitelabels)

# stack air-gapped local (PostgreSQL, Redis, MinIO com Object Lock, vLLM opcional):
cd whitelabels/AGU/infrastructure
docker compose -f docker-compose.airgap.yml --profile ia up -d
```

## Módulos do cenário

| Módulo | Função | Travas |
|--------|--------|--------|
| **Cruzamento Dívida x Reforma Fiscal** | Projeta 2026–2033 o Split Payment D-0 (LFT) sobre a matriz CBS/IBS da EC 132; dinheiro em centavos `bigint`, taxas em bps inteiros | whitelist de títulos, política de split = 10.000 bps, conservação exata do estoque |
| **Escrow segregado (Camada 6)** | Contas `escrow:<tenant>:<purpose>` com trilha hash-encadeada sem API de remoção | saldo nunca negativo, `sum(créditos) − sum(débitos) == sum(saldos)`, proof of reserves |
| **Pools soberanos** | Agregação de escrows com rendimento diário determinístico (`dayIndex` monotônico) | anti-replay por `(poolId, dayIndex)`, saída só para escrow-alvo, conservação por pool |
| **Capacidade Sapiens** | WORM 7 anos, nós OSD (replicação ≥ 3 + headroom 30%), app nodes e GPU de inferência local | air-gap obrigatório, checks de soberania, hash de plano |
| **Failover multi-site** | `STEADY_PRIMARY → FAILOVER → SECONDARY_ACTIVE → FAILBACK → STEADY_PRIMARY` | RPO 0 (lag síncrono), quorum + witness, anti split-brain, eventos hash-encadeados |
| **Motorização de controle** | Despacho único: resolve tenant → baseline soberano → RBAC → motor → auditoria WORM | feature flags por tenant, fail-closed em qualquer desvio |

## Governança

- **Soberania:** `airGapped: true`, `foreignCloudDependency: NONE`, custodia de chaves **exclusiva do órgão** (HSM FIPS 140-3 L3, AES-256-GCM / ECDSA-P384 / SHA-384).
- **Imutabilidade:** `OBJECT_LOCK_COMPLIANCE` 7 anos + `legalHold`, cadeias de auditoria SHA-256 encadeadas (herdadas do plano INMETRO).
- **LGPD:** residência BR, mascaramento de PII, DSR API (reuso da camada `compliance/lgpd-dsr`).
- **Zero lock-in:** OpenTofu + libvirt, Kubernetes NetworkPolicy, MinIO/S3, Ceph, vLLM — sem provedor estrangeiro no caminho crítico.

Documentação executiva completa (5 módulos: topologia, Zero-Trust/criptografia, orquestração/IA, IaC, DR/auditoria): `docs/PLANO-SOVERANIA-AGU.md`.

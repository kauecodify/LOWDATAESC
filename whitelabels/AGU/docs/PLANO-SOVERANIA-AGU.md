# Plano de Soberania Digital — Data Center AGU × LOWDATAESC (5 Módulos Técnicos)

**Contexto:** em 01/12/2026 a AGU inaugurou o novo Data Center (R$ 176 mi; pacote de R$ 591 mi em TI 2023–2025) com objetivo de autonomia tecnológica, rodando IA própria sobre dados sigilosos e processos sob segredo de justiça. Escala de referência: **Sapiens** — ~2 bilhões de documentos, 100 mil usuários, 110 mil intimações/dia, armazenamento distribuído, backups externos e imutabilidade (WORM).

---

## MÓDULO 1 — Topologia Física, Rede e Armazenamento

### Zonas de segurança

```mermaid
flowchart LR
  IN[Internet / gov.br] --> DMZ[Zona DMZ - WAF, reverse proxy]
  subgraph DC[DC-AGU-BRASILIA-01 - air-gapped hibrido]
    DMZ --> CORE[Zona APLICACAO CORE - K8s endurecido, mTLS SPIFFE]
    CORE --> DADOS[Zona DADOS SIGILOSOS - PostgreSQL sincrono, Redis, Ceph OSD, MinIO Object Lock]
    CORE --> IA[Zona IA GPU - vLLM/Nemotron local, Milvus/Qdrant]
    DADOS --> VAULT[Air-Gapped Vault - backups WORM offline]
  end
  DC-SEC[DC-AGU-SECUNDARIO-01 - DR sincrono RPO 0] <-. replicacao sincrona .-> DADOS
```

- **DMZ:** único ponto com egress/ingress de internet; WAF (rate-limit 5.000 rps), proxy reverso, terminação opcional de TLS com re-criptografia mTLS para dentro.
- **Aplicação Core:** Kubernetes endurecido (API server sem acesso externo, RBAC, admission OPA/Gatekeeper). Sem egress direto para internet — todo tráfego externo obrigatoriamente via DMZ.
- **Dados Sigilosos:** PostgreSQL 15 com `synchronous_commit=on` e `synchronous_standby_names` (replicação síncrona → RPO 0), Redis com locks distribuídos, Ceph OSD (EC ou replicação 3) e MinIO com **Object Lock COMPLIANCE 7 anos + legal hold**.
- **IA GPU:** nós com passthrough de GPU (sem virtualização compartilhada), `HF_HUB_OFFLINE=1`, `VLLM_NO_USAGE_STATS=1` — zero telemetria; ingestão só via pipeline de anonimização.
- **Vault:** backup externo ao ambiente principal, fisicamente desconectado (air-gapped), com janelas de sincronização auditadas.

### Rede interna de baixa latência

- **Plano de IA:** InfiniBand HDR (200 Gbps) ou RoCEv2 sobre fabric lossless (PFC + ECN) entre nós de GPU — comunicação coletiva NCCL sem colisão com o tráfego de aplicação.
- **Plano geral:** BGP EVPN-VXLAN com microssegmentação por zona (VNI por zona: DMZ, CORE, DADOS, IA); switches spine-leaf 100/400G; MTU 9000 intra-fabric.
- **Política aplicada no K8s:** `infrastructure/k8s/networkpolicy-ai-egress-deny.yaml` — default-deny ingress+egress na zona IA_GPU, com allowlist apenas para DNS soberano (53), Milvus (19530) e vLLM intra-zona (8000).

### Armazenamento distribuído e imutabilidade

- **Objetos/documentos:** MinIO (S3 API) sobre Ceph, com **Object Lock modo COMPLIANCE** (retenção não pode ser encurtada nem removida — nem por admin) + versionamento + legal hold para processos sob segredo.
- **WORM matemático:** toda trilha crítica é hash-encadeada (SHA-256 sobre JSON canônico, padrão `whitelabels/INMETRO/runtime/audit-chain`), com âncora externa periódica (anti-reescrita, padrão `dividapublica/src/anchor.ts`).
- **Capacidade (planejador `sapiens-capacity.ts`):** 2 bi docs × 512 KB ≈ **954 TiB lógicos**; com replicação 3 + 20% staging ≈ **3,4 PiB brutos**; vault WORM 7 anos ≈ **6,7 PiB**; 9 nós OSD de 512 TiB com headroom de 30%.

---

## MÓDULO 2 — Segurança Zero-Trust, Criptografia e Governança

| Camada | Implementação |
|---|---|
| Identidade | IAM soberano federado com gov.br; zero dependência de IdP estrangeiro; MFA + liveness biométrico (Camada 1 LOWDATAESC) |
| Dispositivo | Device fingerprint assinado criptograficamente + behavioral analytics (Camadas 2–4) |
| Serviço | **mTLS obrigatório** entre todos os microsserviços via SPIFFE/SPIRE (SVID X.509, **TLS 1.3**); OPA sidecar autorizando cada chamada |
| Rede | Default-deny por namespace; egress deny-all nas zonas CORE/DADOS/IA (policy `AGU-SOV-001`) |
| Chaves | **HSM FIPS 140-3 Level 3/4**, custódia **exclusiva do órgão**; algoritmos AES-256-GCM (dados), ECDSA-P384/RSA-4096 (assinatura), SHA-384/SHA-256 (hash); rotação 90 dias |
| Auditoria | Logs assinados criptograficamente, hash-encadeados (WORM sem API de remoção), âncora externa, verificação por recomputação cega (`verifyEscrowAndPools`, `verifyAuditChains`) |
| LGPD | Base legal art. 23 (políticas públicas), residência BR, mascaramento de PII (`dividapublica/src/security/pii-mask.ts`), DSR API (`compliance/lgpd-dsr/dsr-api.ts`), crypto-wipe |

**Princípio fail-closed:** `assertSovereignBaseline` bloqueia todo o plano de controle se air-gap, custódia de chaves, WORM ≥ 7 anos, RPO 0 ou residência BR forem violados — nenhuma operação parcial.

---

## MÓDULO 3 — Orquestração de Contêineres e Stack de IA Soberana

- **Orquestração:** Kubernetes bare-metal endurecido (ou OpenShift/Rancher para ciclo de vida), control plane 3 nós, workers segregados por zona com taints/labels (`zone=IA_GPU`, `zone=DADOS_SIGILOSOS`).
- **Service mesh:** mTLS universal (SPIFFE/SPIRE ou Istio em modo STRICT), autorização L7 por identidade de workload.
- **IA local (zona IA_GPU):**
  - **Inferência:** vLLM (open-weights, ex.: família Nemotron 30B-A3B já integrada em `whitelabels/NEMOTRON`) — sem chamadas externas, sem telemetria.
  - **Vetores:** Milvus/Qdrant locais na zona de dados; embeddings gerados in-site.
  - **MLOps:** pipelines de treino/fine-tuning com **anonimização e saneamento obrigatórios** antes do processamento (PII masking + defesa de prompt injection + validação de saída JSON, padrão `runtime/inference-pipeline.ts`); nenhum conteúdo de prompt retido — apenas `promptHash`/`outputHash` encadeados.
- **Bridges determinísticos:** o agente planeja; motores determinísticos (dividapublica/INMETRO) executam e assinam — nenhum cálculo monetário passa por LLM.

---

## MÓDULO 4 — Infraestrutura como Código (artefatos entregues)

1. **OpenTofu on-premises** (`infrastructure/tofu/main.tf`): rede isolada (`mode=none`, sem gateway de internet), control plane 3 nós, 6+ nós OSD 4 TiB, nós de app, nós de GPU com passthrough PCI e **buckets MinIO com Object Lock COMPLIANCE 2.555 dias**.
2. **Kubernetes NetworkPolicy** (`infrastructure/k8s/networkpolicy-ai-egress-deny.yaml`): default-deny total + allowlist mínima (DNS interno, Milvus, vLLM intra-zona) + ingress restrito ao gateway core.
3. **Stack air-gapped executável** (`infrastructure/docker-compose.airgap.yml`): PostgreSQL (replicação síncrona RPO 0), Redis, MinIO com retenção WORM aplicada por `mc retention`, vLLM offline (profile `ia`), Prometheus/Grafana sem telemetria — rede Docker `internal: true`.

---

## MÓDULO 5 — Disaster Recovery e Auditoria Contínua

### Failover (implementado em `control/failover.ts`)

```text
STEADY_PRIMARY ──trigger──▶ FAILOVER_IN_PROGRESS ──promote──▶ SECONDARY_ACTIVE
       ▲                                                            │
       └──────── completeFailback ◀── FAILBACK_IN_PROGRESS ◀─failback┘
```

- Travas: **RPO 0** (replicação síncrona; lag > 0 bloqueia promocão), **quorum + witness** (anti split-brain), transições inválidas rejeitadas, cada evento hash-encadeado.
- RTO alvo: 15 min. Vault air-gapped: RPO 24h / RTO 4h (recuperação de ransomware/destruição lógica).

### Observabilidade e resposta a incidentes

- **SLIs/SLOs:** disponibilidade Sapiens ≥ 99,99%; p95 das 110 mil intimações/dia < 100 ms; lag de replicação = 0 s; integridade das cadeias de auditoria = 100% (verificação contínua); egress violations = 0 (probe a cada 60 s).
- **Protocolo:** detecção (Prometheus/Grafana + probes de egress) → contenção (isolar namespace, revogar SVIDs) → erradicação → recuperação a partir do vault WORM → lição. Violações de egress ou de integridade de trilha acionam SOC com bloqueio automático (`BLOCK_AND_ALERT_SOC`).

### Cruzamento Dívida Pública × Reforma Fiscal (diferencial estratégico)

O engine `debt-fiscal-cross.ts` cruza, ano a ano (2026–2033), a **matriz EC 132/LC 214** (CBS 0,9%+0,1% no ano-teste; CBS 8,8% plena em 2027; transição IBS n/10 sobre 17,7%; ICMS/ISS extintos em 2033) com o **Split Payment D-0** do módulo `dividapublica`: a fração em bps destinada ao escrow de amortização é aplicada sobre o estoque da dívida em títulos whitelisted (LFT), com conservação exata em centavos `bigint`, crescimento nominal inteiro (bps a.a.) e evidência `evidenceHash` auditável. Resultado: trajetória determinística de amortização da dívida pública financiada pelo próprio fluxo de arrecadação, com trilha imutável — insumo direto para despachos da AGU junto a STN/Tesouro.

---

## Execução

```bash
npm run test:agu     # 26/26 validações e2e do cenário AGU
npm run test:all     # INMETRO + NEMOTRON + AGU
```

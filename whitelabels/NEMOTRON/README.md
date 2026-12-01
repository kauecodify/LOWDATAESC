# whitelabels/NEMOTRON — Motor de IA Soberano LOWDATAESC

Camada cognitiva do LOWDATAESC baseada em **NVIDIA Nemotron** (família 30B-A3B: arquitetura híbrida Mamba + Transformer + MoE, janela de **1M tokens**, ~3B parâmetros ativos por token), integrada aos 6 módulos determinísticos do `whitelabels/INMETRO/`.

**Regra de ouro: INMETRO é a verdade criptográfica (Merkle, HMAC, bigint). NEMOTRON é a inteligência cognitiva (análise, raciocínio, geração).** Nenhum cálculo monetário passa por LLM; nenhum dado sensível entra em prompt; toda inferência é auditada sem retenção de conteúdo (policy `NEMOTRON-GOV-001`).

## Estrutura

```text
whitelabels/NEMOTRON/
├── config/nemotron.manifest.json     # modelo, modos de deploy, tenants, governance
├── adapters/
│   ├── nemotron-api.ts               # API NVIDIA NIM / OpenRouter (compatível OpenAI, streaming SSE)
│   ├── nemotron-docker.ts            # NVIDIA NIM via Docker/TensorRT-LLM (on-premise, H100/A100)
│   └── nemotron-local.ts             # Open Weights (Ollama/vLLM/llama.cpp, air-gapped)
├── engines/
│   ├── regulatory-llm.ts             # ingestão 1M tokens + insights regulatórios
│   ├── legal-reasoning.ts            # raciocínio TBT agêntico (Chain-of-Thought, 5 testes)
│   ├── tool-caller.ts                # Agentic AI chamando APIs INMETRO (DPP/NF-e/CBAM)
│   ├── moe-processor.ts              # ESG em escala (Ibovespa) com validação determinística
│   └── nemotron-orchestrator.ts      # roteamento + governance + budget + log WORM
├── integrations/inmetro-bridge.ts    # camada de motorização: consenso clássico×LLM, ferramentas INMETRO
├── runtime/
│   ├── inference-pipeline.ts         # retenção zero, prompt injection defense, sanitização low-data
│   └── token-budget.ts               # ledger de tokens por tenant + rate limit horário
├── policies/ai-governance.policy.json
├── schemas/nemotron-openapi.yaml
└── tests/validate-nemotron.ts        # validação e2e com LLM mock determinístico (sem rede)
```

## Modos de deploy

| Modo | Latência típica | Privacidade | Custo | Ideal para |
|------|-----------------|-------------|-------|------------|
| **API (NIM)** | ~200ms | dados saem do tenant | $/token | dados públicos regulatórios, escala rápida |
| **Docker (NIM)** | ~50ms | 100% on-premise | GPU dedicada | produção corporativa, dados sensíveis |
| **Local (Ollama/vLLM/llama.cpp)** | ~100ms | air-gapped | zero marginal | sovereign cloud, PMEs, testes |

Modo por tenant vem do manifest (`tenants.<slug>.deploymentMode`). Dados sensíveis seguem apenas para modos `docker`/`local` (`sovereignDataOnly`).

## Governança de IA (`policies/ai-governance.policy.json`)

- **Retenção zero**: o log de inferência persiste somente `promptHash`/`outputHash` SHA-256 encadeados (WORM) + contadores de tokens — nunca conteúdo.
- **Prompt injection defense**: heurística determinística bloqueia overrides ("ignore as instruções", "reveal system prompt", etc.).
- **Sanitização Low-Data**: campos da política INMETRO (`formula_quimica`, `custos_unitarios`, `fornecedores_primarios`...) são substituídos por hash antes de qualquer chamada.
- **Validação de saída**: JSON estruturado obrigatório; falha de parse → fallback determinístico + fila de revisão humana.
- **Consenso obrigatório**: classificação clássica (INMETRO) × LLM → `CONSISTENT` | `DIVERGENT`; divergência bloqueia emissão automática.

## Integração INMETRO (`integrations/inmetro-bridge.ts`)

| Fluxo | Engine determinístico | Engine cognitivo |
|------|----------------------|------------------|
| Early Warning (Cenário F) | `early-warning` (NCM×HS) | `regulatory-llm` (1M tokens) |
| Triagem TBT (Cenário F) | `legal-triage` (3 classes) | `legal-reasoning` (CoT, 5 testes) → consenso |
| DPP agêntico (Cenário G) | `dpp` (Merkle/HMAC), `tax-impact`, `nfe-ready` | `tool-caller` (agentic loop) |
| Greenwashing (Cenário I) | `greenwashing` (score 0-100) | `regulatory-llm` (contexto) |
| Portfolio ESG (Cenário H) | validação de elegibilidade | `moe-processor` (lotes paralelos) |

As ferramentas determinísticas (`check_equivalence`, `issue_dpp`, `verify_dpp`, `simulate_tax_impact`, `check_nfe_ready`, `scan_greenwashing`, `get_esg_dataset`) são registradas no tool-caller via `INMETROBridge.registerINMETROTools()` — o agente planeja; o INMETRO executa e assina.

## Execução

```bash
npm run test:nemotron    # validação e2e (sem rede: LLM mock determinístico)
npm run test:all         # test:inmetro + test:nemotron
npm run typecheck:engine-whitelabels
```

Produção (com rede real): `NVIDIA_API_KEY` (NIM/OpenRouter) ou NIM Docker local — ver `NemotronDockerAdapter.getDockerRunCommand()`.

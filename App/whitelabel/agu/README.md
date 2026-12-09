# AGU WHITELABEL · SIMULAÇÃO DE REPASSE R$ 100 BILHÕES · MATRIX 2077

Pacote de documentação do whitelabel da **Advocacia-Geral da União (AGU)**
sobre a plataforma LOWDATAESC SPLIT REPASSE · MATRIX 2077.

Escopo: 513 deputados + 81 senadores + corte (11 STF no modo padrão ou
134 magistrados no modo tribunais superiores) = **605 ou 728 entidades**.
Pool simulado de **R$ 100.000.000.000,00** (10_000_000_000_000 centavos, i64).
Aritmética exclusiva em centavos inteiros + basis points. Nenhum float em dinheiro.

> **AVISO PERMANENTE**: esta é uma SIMULAÇÃO. Nenhum valor é movimentado.
> Dados fictícios para fins de demonstração técnica. O badge "SIMULAÇÃO"
> é obrigatório em todas as telas, em todos os ambientes.

## Índice da documentação

| Documento | Conteúdo |
|---|---|
| [manual-tecnico.md](manual-tecnico.md) | Manual técnico de aplicação em cenário real: arquitetura, modelo de dados, integração, performance, deploy, segurança, LGPD, observabilidade |
| [design-system.md](design-system.md) | Design system híbrido AGU + Matrix 2077: tokens, regras de whitelabel, componentes, acessibilidade |
| [api/openapi.yaml](api/openapi.yaml) | Contrato OpenAPI 3.1 completo da API de simulação |
| [api/ws-contract.md](api/ws-contract.md) | Contrato WebSocket: eventos de streaming, canais, backpressure, reconexão |
| [benchmark-report.md](benchmark-report.md) | Metodologia e relatório de SLA (p50/p95/p99 por cenário) |
| [runbook-operacional.md](runbook-operacional.md) | Runbook operacional: incidentes, escalonamento, manutenção, backup |
| [checklist-aceite.md](checklist-aceite.md) | Critérios de aceite verificáveis (go/no-go de release) |
| [branding/branding.json](branding/branding.json) | Configuração de branding servida por `GET /whitelabel/branding` |
| [branding/logo-agu.svg](branding/logo-agu.svg) | Logomark AGU monocromático (SVG inline-ready) |

## Resumo executivo

| Dimensão | Especificação |
|---|---|
| Entidades | 513 deputados + 81 senadores + corte (11 STF ou 134 tribunais) = 605 ou 728 |
| Pool | R$ 100.000.000.000,00 = 10_000_000_000_000 centavos (i64) |
| SLA | p95 < 500ms (605) · p95 < 1.5s (728) · primeiro chunk < 200ms |
| Whitelabel | AGU — azul #1351B4 + ouro #FFCD07 + logomark + disclaimer obrigatório |
| Estética | Matrix 2077 (HUD escuro, mono tabular, scanlines, glow semântico) |
| Arquitetura | Core Rust/Go + streaming WS em chunks de 50-100 + virtualização + Web Worker |
| Auditoria | SHA-256 encadeado por perna + Merkle root do lote + timeline imutável |
| Aritmética | i64 centavos + u32 bp + maior resto — zero float (grep no CI) |

## Requisitos mínimos de cenário real

- Node.js 20 LTS, PostgreSQL 15+, Redis 7+ (cache de config ativa)
- Core de split em Rust (napi-rs) ou Go — opcional apenas se SLA via Node puro for insuficiente; o núcleo de maior resto em Node atende ~50µs para 728 entidades, o gargalo real é SHA-256 em lote
- TLS terminado no proxy reverso; WebSocket atrás do mesmo domínio (`/api/v2/ws`)
- Badge SIMULAÇÃO e disclaimer impossíveis de remover sem alteração de código

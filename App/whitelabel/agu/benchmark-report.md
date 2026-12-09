# RELATÓRIO DE BENCHMARK — AGU SIMULAÇÃO DE REPASSE

Metodologia e resultados de SLA por cenário. SLA de release: **p95 estourado
é bug de release**, não item de backlog.

## 1. Metodologia

- Ambiente de medida: 100 iterações por cenário após warm-up de 10.
- Medição: `performance.now()` no cliente, `process.hrtime.bigint()` no
  servidor. Clocks nunca misturados na mesma métrica.
- Cenários: escopos COMPLETO (728), SO_DEPUTADOS (605 equivalentes de carga
  linear), SO_CORTE_SUPERIORES (134), com modos equal/percentual/custom.
- Carga de hash: SHA-256 por perna com paralelismo real (rayon no core Rust
  ou pool de worker_threads em Node). Paralelismo = núcleos físicos.
- Reportar p50 / p95 / p99. Descartar somente iterações com falha de rede
  documentada (não descartar outliers silenciosamente).

## 2. SLA contratuais

| Cenário | Entidades | SLA p50 | SLA p95 | SLA p99 |
|---|---|---|---|---|
| Equal split 605 | 605 | 50ms | 200ms | 400ms |
| Equal split 728 | 728 | 80ms | 300ms | 600ms |
| Percentual 605 | 605 | 80ms | 400ms | 800ms |
| Custom + hash SHA-256 | 728 | 150ms | 800ms | 1.5s |
| Cadeia de hash completa | 728 | 200ms | 1.2s | 2s |
| Primeiro chunk (qualquer cenário) | — | — | < 200ms | — |
| Render de 728 linhas virtualizadas | — | — | < 50ms | — |

## 3. Orçamento por etapa (728 entidades)

| Operação | 605 entidades | 728 entidades | Técnica obrigatória |
|---|---|---|---|
| Allocate (maior resto) | ~40µs | ~50µs | i64 + u32, O(n log n) |
| SHA-256 encadeado (paralelo) | ~60ms | ~80ms | rayon / worker_threads |
| Serialize + persist | ~150ms | ~200ms | COPY / insert massa |
| Broadcast WS (chunks) | ~200ms | ~250ms | hub com buffer + backpressure |
| **Total p50 estimado** | **~80ms** | **~120ms** | |
| **Total p95 estimado** | **~250ms** | **~400ms** | |

## 4. Resultados medidos

Preencher a cada release. Pipeline executa o benchmark e anexa os números.

| Cenário | p50 medido | p95 medido | p99 medido | SLA p95 | Status |
|---|---|---|---|---|---|
| Equal 605 | — | — | — | 200ms | PENDENTE |
| Equal 728 | — | — | — | 300ms | PENDENTE |
| Percentual 605 | — | — | — | 400ms | PENDENTE |
| Custom+hash 728 | — | — | — | 800ms | PENDENTE |
| Cadeia completa 728 | — | — | — | 1.2s | PENDENTE |
| Primeiro chunk | — | — | — | 200ms | PENDENTE |

Critério de preenchimento: rodar `npm run bench` (ou equivalente do core) no
ambiente de staging com hardware equivalente à produção; colar a saída aqui.

## 5. Testes de performance automatizados (§11.3 do prompt mestre)

- Allocate 728 entidades: p95 < 200µs (teste unitário com 100 medições).
- SHA-256 de 728 hashes paralelos: p95 < 200ms.
- Endpoint `/simulacao/executar` com 605: p95 < 500ms até o primeiro chunk.
- Endpoint com 728: p95 < 1.5s até `split_completed`.
- Cliente: render de 728 linhas virtualizadas em < 50ms (medição no teste de
  componente com profiler).

## 6. Falhas conhecidas que violam SLA

| Anti-padrão | Impacto típico | Correção |
|---|---|---|
| SHA-256 serial | +600ms em 728 | paralelizar (rayon / worker pool) |
| Insert linha a linha | +400ms | COPY ou insert massa por chunk |
| setState por chunk no cliente | UI trava | buffer + requestAnimationFrame |
| Lista sem virtualização | render > 1s | react-virtuoso, ~40 linhas no DOM |
| `toFixed`/float em aritmética | erro silencioso de centavo | inteiros + bp (grep no CI) |

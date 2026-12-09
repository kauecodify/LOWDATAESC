# CHECKLIST DE ACEITE — AGU WHITELABEL · SIMULAÇÃO DE REPASSE

Go/no-go de release. Cada item é verificável por teste automatizado, revisão
de código ou evidência anexada. Release não sai com item crítico pendente.

## 1. Aritmética e integridade (crítico)

- [ ] Simulação processa 728 entidades com R$ 100.000.000.000,00 sem perder 1 centavo
- [ ] Soma dos `brutoCents` de todos os chunks === 10_000_000_000_000 (teste automatizado)
- [ ] `allocateByBp` com 605 e 728 pesos iguais soma exatamente o pool
- [ ] Property-based: 10.000 splits aleatórios, soma sempre exata
- [ ] `parseBRL('100.000.000.000,00')` === 10_000_000_000_000 e `parseBRL('0,01')` === 1
- [ ] Grep de CI falha o build se encontrar float em aritmética monetária
- [ ] Cadeia de 728 hashes verificável; alterar 1 byte invalida a partir do ponto
- [ ] Merkle root de 728 folhas determinístico

## 2. Performance (crítico)

- [ ] Allocate 728 entidades: p95 < 200µs
- [ ] SHA-256 de 728 hashes paralelos: p95 < 200ms
- [ ] `/simulacao/executar` com 605: p95 < 500ms até o primeiro chunk
- [ ] `/simulacao/executar` com 728: p95 < 1.5s até `split_completed`
- [ ] Primeiro chunk < 200ms (percepção de responsividade)
- [ ] 728 linhas virtualizadas renderizam em < 50ms, scroll 60fps
- [ ] `benchmark-report.md` §4 preenchido com resultados da release

## 3. Streaming e WebSocket (crítico)

- [ ] `POST /simulacao/executar` com escopo COMPLETO + 100B responde 202 imediato
- [ ] `split_chunk` sequencial (seq 0..N) com `hasMore` no último
- [ ] `split_completed` com `elapsedMs` dentro do SLA
- [ ] 409 quando já há simulação em curso
- [ ] Backpressure: cliente lento não bloqueia demais assinantes
- [ ] Reconexão com backoff 1s→30s, teto 5 tentativas, resync via GET
- [ ] `txId` já completado reenvia `split_completed` imediatamente no subscribe

## 4. Whitelabel AGU (crítico)

- [ ] `GET /whitelabel/branding` retorna cores corretas (#1351B4, #FFCD07)
- [ ] Header renderiza logomark + "Advocacia-Geral da União"
- [ ] Badge "SIMULAÇÃO" visível em todas as telas, todos os ambientes
- [ ] Disclaimer no footer e no modal de confirmação
- [ ] Watermark diagonal "AGU · SIMULAÇÃO" presente
- [ ] Semântica de cor respeitada (azul=institucional, estado verde/âmbar/magenta)

## 5. Admin e governança (crítico)

- [ ] Publicar sem TOTP → 403
- [ ] Publicar com variação ≥ ±5 p.p. sem approve → 403
- [ ] Publicar com ±5 p.p. + approve + TOTP → 200 e evento `split_config_updated`
- [ ] Remover ESCROW → 422
- [ ] Tentativa negada gera `split_audit` action=DENY
- [ ] Timeout 24h de PENDING_APPROVAL → REJECTED
- [ ] READ_ONLY durante simulação em curso (escritas de config → 409)

## 6. Acessibilidade (crítico)

- [ ] axe-core: zero violações críticas
- [ ] `prefers-reduced-motion` respeitado (sem animações)
- [ ] Navegação por teclado completa (tabs, sliders, modal 2FA)
- [ ] Contraste WCAG AA em todos os números e labels
- [ ] `aria-live="polite"` no ledger streaming
- [ ] Status sempre glifo + texto (nunca só cor)
- [ ] tabular-nums em todos os valores monetários

## 7. Entregáveis do pacote

- [ ] tokens.css (AGU + Matrix híbrido) — `design-system.md`
- [ ] tailwind.config.js (cores agu.*, state.*) — `design-system.md`
- [ ] lib/money.ts, lib/hash.ts, lib/api.ts (referência no manual §4)
- [ ] hooks/useWebSocket.ts, useSimulacao.ts, useEntidades.ts, useBranding.ts
- [ ] workers/auditWorker.ts (Web Worker para hash)
- [ ] components/agu/*, components/hud/*, components/simulacao/*, components/admin/*
- [ ] index.html golden reference (single-file, 728 entidades, 100B)
- [ ] SQL migrations (manual §3)
- [ ] OpenAPI 3.1 (`api/openapi.yaml`) + contrato WS (`api/ws-contract.md`)
- [ ] Suíte de testes §11 passando no pipeline
- [ ] README com setup, deploy, política de segurança e SLA
- [ ] Benchmark report preenchido

## 8. Conformidade

- [ ] Nenhum emoji em nenhum texto da UI ou documentação
- [ ] Nenhum segredo em repositório/imagem; TOTP de produção difere do vetor de teste
- [ ] Dados de entidades 100% fictícios (sem nomes reais)
- [ ] Footer "Ambiente Não-Produtivo" presente
- [ ] Backend recusa inicializar em produção com segredo de teste

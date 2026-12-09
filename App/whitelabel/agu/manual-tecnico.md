# MANUAL TÉCNICO — AGU WHITELABEL · SIMULAÇÃO DE REPASSE R$ 100 BILHÕES

Versão 2.0 · Whitelabel AGU sobre LOWDATAESC SPLIT REPASSE · MATRIX 2077
Público-alvo: engenharia de plataforma, SRE, segurança da informação e times de
integração da Advocacia-Geral da União.

> **DISCLAIMER OBRIGATÓRIO**: Esta é uma SIMULAÇÃO. Nenhum valor é movimentado.
> Dados fictícios para fins de demonstração técnica. Este manual descreve a
> aplicação do sistema em cenário real de demonstração técnica, nunca em
> operação financeira efetiva.

---

## 1. VISÃO GERAL

### 1.1 O que o sistema faz

Executa a divisão determinística de um pool de até R$ 100.000.000.000,00
entre 605 (modo STF) ou 728 entidades (modo tribunais superiores),
com:

- Aritmética exata: centavos inteiros (i64) + basis points (u32), método do
  maior resto. A soma das pernas é igual ao total, sem perda de centavo.
- Auditoria criptográfica: SHA-256 por perna, encadeada (`prevHash`) e
  consolidada em Merkle root do lote.
- Streaming em tempo real: resultados entregues em chunks de 50-100 entidades
  via WebSocket; primeiro chunk < 200ms.
- Governança: workflow DRAFT → PENDING_APPROVAL → PUBLISHED/REJECTED, 2FA
  (TOTP RFC 6238) na publicação, segunda assinatura para variação ≥ ±5 p.p.,
  tentativas negadas auditadas como DENY.
- Whitelabel AGU: identidade institucional (azul #1351B4, ouro #FFCD07,
  logomark, Rawline) sobre a estrutura HUD Matrix 2077.

### 1.2 Escopo de entidades

| Bloco | Quantidade | Composição |
|---|---|---|
| Câmara dos Deputados | 513 | id, nome, partido, uf, legislatura, saldo, status |
| Senado Federal | 81 | id, nome, partido, uf, mandato, saldo, status |
| Corte — modo STF | 11 | ministros do STF |
| Corte — modo completo | 134 | STF 11, STJ 33, TST 27, TSE 7, STM 15, CNJ 15, CNMP 17, TCU 9 |
| **Total modo STF** | **605** | 513 + 81 + 11 |
| **Total modo completo** | **728** | 513 + 81 + 134 |

TCU é incluído por completude institucional, embora não seja tribunal superior
strictu sensu.

### 1.3 Modos de split

- `equal` — igualitário: 10_000_000_000_000 / N, maior resto resolve o resíduo.
- `percentual` — bp por entidade da config publicada (soma obrigatória 10000 bp).
- `custom` — pesos por entidade informados na requisição.

Split default por perna: 75% líquido / 17% retenção / 7.5% escrow / 0.5% taxa.

---

## 2. ARQUITETURA

### 2.1 Diagrama lógico

```
+------------------------------------------------------------------+
| Proxy reverso (nginx/traefik) — TLS, rate limit, WS upgrade       |
+------------------------------------------------------------------+
        |                                    |
+----------------+                   +---------------------------+
| API Gateway    |                   | WebSocket Hub             |
| (Node 20 /     |                   | canais: public/admin/     |
| Fastify/http)  |                   | tx:<id>                   |
| JWT + RBAC     |                   | chunks 50-100 + backpress |
+----------------+                   +---------------------------+
        |                                    ^
        | gRPC interno (opcional)            |
+----------------+                           |
| Core de Split  |---------------------------+
| Rust napi-rs   |
| ou Go cgo      |
| - allocate i64 |
| - SHA-256 rayon|
| - merkle root  |
+----------------+
        |
+----------------+     +----------------+
| PostgreSQL 15  |     | Redis 7        |
| entidade,      |     | config ativa,  |
| split_config,  |     | idempotência,  |
| ledger, audit  |     | rate limit     |
+----------------+     +----------------+
```

### 2.2 Decisões de implementação

1. **Core de split**: a alocação por maior resto é O(n log n) e roda em ~50µs
   para 728 entidades mesmo em Node puro. O core Rust/Go é obrigatório apenas
   para o hashing em lote paralelo (rayon/tokio): SHA-256 de 728 pernas deve
   ficar abaixo de 100ms, o que exige paralelismo real em múltiplos núcleos.
   Se o orçamento de latência apertar, compile o crate `sha2` para WASM e use
   o mesmo código no cliente (verificação client-side opcional).
2. **Streaming em vez de resposta monolítica**: `POST /simulacao/executar`
   responde 202 imediatamente com `txId` e processa em background, emitindo
   `split_chunk` a cada 50-100 entidades. Isso garante primeiro byte útil
   < 200ms independentemente do total.
3. **Backpressure**: cliente sem consumo por 5s faz o hub pausar o fluxo do
   `txId` e retomar ao voltar a consumir. Cliente lento nunca bloqueia os
   demais assinantes do canal.
4. **Persistência do lote**: `simulacao_lote` guarda status, contadores e
   `hash_raiz`; `ledger_event` guarda as pernas. Para 728 entidades por lote
   use `COPY` (PostgreSQL binary copy) ou insert em massa de 100 em 100 —
   nunca insert por linha em loop assíncrono descontrolado.

### 2.3 Fluxo de processamento (sequência)

```
Cliente                Gateway            Core               Hub WS
  | POST /simulacao/executar |            |                  |
  |------------------------>| valida +    |                  |
  |                         | cria lote   |                  |
  |<--- 202 {txId,processing,totalEntidades,estimatedMs}     |
  | subscribe tx:<txId> ----------------------------------->  |
  |                         | allocate    |                  |
  |                         | (maior resto, <5ms)            |
  |                         | hash lote em paralelo          |
  |                         | persist chunk + emit ---->      |
  |<-- split_chunk seq 0 -----------------------------------  |
  |<-- split_chunk seq 1 -----------------------------------  |
  |<-- split_completed {hashRaiz, elapsedMs, distribuicao}--  |
```

---

## 3. MODELO DE DADOS

Executar em ordem. Migração única recomendada: `001_agu_whitelabel.sql`.

```sql
-- Entidades beneficiárias (uma tabela para todos os blocos)
CREATE TABLE entidade (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo          TEXT NOT NULL CHECK (tipo IN ('DEPUTADO','SENADOR','MINISTRO')),
  nome          TEXT NOT NULL,
  partido       TEXT,
  uf            TEXT CHECK (length(uf)=2),
  tribunal      TEXT,
  cargo         TEXT,
  saldo_cents   BIGINT NOT NULL DEFAULT 0 CHECK (saldo_cents >= 0),
  audit_status  TEXT NOT NULL DEFAULT 'ok' CHECK (audit_status IN ('ok','pending','fail')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_entidade_tipo ON entidade(tipo);
CREATE INDEX idx_entidade_tribunal ON entidade(tribunal) WHERE tribunal IS NOT NULL;

-- Config versionada de percentuais
CREATE TABLE split_config (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version       TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','PUBLISHED','REJECTED')),
  created_by    UUID NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ,
  previous_hash TEXT,
  hash          TEXT NOT NULL,
  signature     TEXT
);

CREATE TABLE entidade_split (
  config_id     UUID NOT NULL REFERENCES split_config(id) ON DELETE CASCADE,
  entidade_id   UUID NOT NULL REFERENCES entidade(id),
  percentual_bp INT  NOT NULL CHECK (percentual_bp BETWEEN 0 AND 10000),
  PRIMARY KEY (config_id, entidade_id)
);

CREATE TABLE carteira_split (
  config_id      UUID NOT NULL REFERENCES split_config(id) ON DELETE CASCADE,
  entidade_id    UUID NOT NULL REFERENCES entidade(id),
  carteira_tipo  TEXT NOT NULL CHECK (carteira_tipo IN ('LIQUIDA','RETENCAO','ESCROW','TAXA','CUSTOM')),
  carteira_id    TEXT,
  percentual_bp  INT  NOT NULL CHECK (percentual_bp BETWEEN 0 AND 10000),
  min_bp         INT  NOT NULL DEFAULT 0,
  PRIMARY KEY (config_id, entidade_id, carteira_tipo)
);

-- Lote de simulação (um run de até 100B)
CREATE TABLE simulacao_lote (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_id             UUID NOT NULL UNIQUE,
  valor_total_cents BIGINT NOT NULL,
  config_id         UUID REFERENCES split_config(id),
  status            TEXT NOT NULL CHECK (status IN ('processing','completed','failed')),
  total_entidades   INT NOT NULL,
  processadas       INT NOT NULL DEFAULT 0,
  hash_raiz         TEXT,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at      TIMESTAMPTZ,
  elapsed_ms        INT
);

-- Ledger por entidade
CREATE TABLE ledger_event (
  id             BIGSERIAL PRIMARY KEY,
  tx_id          UUID NOT NULL REFERENCES simulacao_lote(tx_id),
  entidade_id    UUID NOT NULL REFERENCES entidade(id),
  entidade_nome  TEXT NOT NULL,
  bruto_cents    BIGINT NOT NULL,
  liquido_cents  BIGINT NOT NULL,
  retencao_cents BIGINT NOT NULL,
  escrow_cents   BIGINT NOT NULL,
  taxa_cents     BIGINT NOT NULL,
  hash           TEXT NOT NULL,
  prev_hash      TEXT,
  status         TEXT NOT NULL CHECK (status IN ('pending','ok','fail')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ledger_tx ON ledger_event(tx_id, id);
CREATE INDEX idx_ledger_entidade ON ledger_event(entidade_id, created_at);

-- Auditoria de config
CREATE TABLE split_audit (
  id BIGSERIAL PRIMARY KEY,
  config_id UUID REFERENCES split_config(id),
  actor_id  UUID NOT NULL,
  action    TEXT NOT NULL,
  field     TEXT, from_value TEXT, to_value TEXT,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  hash      TEXT NOT NULL, prev_hash TEXT
);
```

Notas de implementação:

- `escrow_cents` e `retencao_cents` têm mínimo legal: ESCROW nunca abaixo de
  50 bp (0.5%) por entidade; tentativa de remover audita DENY e responde 422.
- O índice de ledger por entidade é ascendente para permitir cursor
  (`id > $last`) — paginação por `OFFSET` degrada com 728+ linhas por lote.
- `simulacao_lote.processadas` é atualizado por chunk (não por linha).

---

## 4. ARITMÉTICA MONETÁRIA (NÚCLEO CRÍTICO)

Regra absoluta: **zero float em dinheiro**. Valores em `number` JavaScript são
aceitáveis até 2^53 (o pool de 10_000_000_000_000 centavos está seguro), mas
toda operação deve ser inteira:

```ts
export function parseBRL(str: string): number {
  const clean = str.replace(/[^\d,]/g, '').replace(',', '.');
  const n = parseFloat(clean);
  return isNaN(n) ? 0 : Math.round(n * 100);
}

export const fmtBRL = (c: number) =>
  (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const fmtBp = (bp: number) => (bp / 100).toFixed(2) + '%';

export function allocateByBp(
  totalCents: number,
  weights: { id: string; bp: number }[]
): { id: string; cents: number }[] {
  const totalBp = weights.reduce((s, w) => s + w.bp, 0);
  if (totalBp === 0) return weights.map(w => ({ id: w.id, cents: 0 }));
  const raw = weights.map(w => ({ id: w.id, exact: (totalCents * w.bp) / totalBp }));
  const floored = raw.map(r => ({
    id: r.id, cents: Math.floor(r.exact), frac: r.exact - Math.floor(r.exact),
  }));
  let rem = totalCents - floored.reduce((s, r) => s + r.cents, 0);
  floored.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < rem; i++) floored[i % floored.length].cents += 1;
  return floored.map(r => ({ id: r.id, cents: r.cents }));
}
```

Invariantes verificados por teste obrigatório:

- `allocateByBp(10_000_000_000_000, 605 pesos iguais)` → soma exata do pool.
- `allocateByBp(10_000_000_000_000, 728 pesos iguais)` → soma exata do pool.
- Property-based: 10.000 splits aleatórios, soma sempre exata.
- No core Rust/Go: `i64` para centavos, `u32` para bp, `u128` no produto
  intermediário `totalCents * bp` (em Rust: `(total as i128 * bp as i128)`,
  depois divisão inteira e resto para o maior resto).

Grep de CI que deve falhar o build se encontrar float em contexto monetário:

```
grep -rnE "(parseFloat|toFixed\()[^)]*\b(cents|saldo|bruto|liquido|pool)" src/
```

---

## 5. PERFORMANCE — COMO ATINGIR O SLA

### 5.1 Orçamento de latência (728 entidades, modo completo)

| Etapa | Orçamento | Técnica |
|---|---|---|
| Validação + criação do lote | 10ms | validação síncrona barata, insert único |
| Allocate (maior resto) | 5ms | O(n log n), i64/u32 |
| SHA-256 de 728 pernas | 100ms | rayon/tokio paralelo, núcleos físicos |
| Merkle root | 5ms | redução em árvore, SHA-256 pareado |
| Persist chunk (100/100) | 60ms | COPY ou insert massa |
| Broadcast chunks WS | 80ms | hub com buffer, backpressure |
| **Total p95 alvo** | **< 1.5s** | folga 3x sobre a soma dos p95 individuais |

### 5.2 Técnicas obrigatórias

1. **Streaming por chunks de 50-100**: a resposta HTTP é 202 imediato; os
   dados fluem por WS. Primeiro chunk < 200ms é requisito de produto, não
   otimização.
2. **Virtualização de lista** (react-virtuoso): DOM nunca renderiza mais de
   ~40 linhas simultâneas; 728 linhas virtualizadas em < 50ms.
3. **Web Worker** para verificação de hash no cliente (a UI thread nunca
   calcula SHA-256). Opcionalmente WASM (`sha2` via wasm-pack) para paridade
   exata com o servidor.
4. **Buffer + requestAnimationFrame** no hook de simulação: chunks chegam
   agrupados e são aplicados num único render por frame (ver §9.2 do prompt
   mestre / hook `useSimulacao`).
5. **IndexDB** para cache local do ledger histórico; `localStorage` somente
   para preferências de UI.
6. **Redis** para config ativa e idempotência de `txId` (SET NX EX 300).

### 5.3 Metodologia de medição

- `performance.now()` no cliente; hrtime no servidor.
- Rodar 100 iterações por cenário após warm-up de 10.
- Reportar p50/p95/p99 — ver `benchmark-report.md` para o template.
- SLA de release: p95 estourado é bug de release, não item de backlog.

---

## 6. CONFIGURAÇÃO (CENÁRIO REAL)

### 6.1 Variáveis de ambiente

| Variável | Obrigatória | Default | Descrição |
|---|---|---|---|
| `PORT` | não | 8787 | porta HTTP/WS |
| `DATABASE_URL` | sim (prod) | — | PostgreSQL; ausente = store em memória (apenas dev) |
| `REDIS_URL` | sim (prod) | — | cache de config ativa + idempotência |
| `TOTP_SECRET` | sim (prod) | vetor de teste RFC 6238 em dev | segredo base32 do TOTP de publicação |
| `ADMIN_TOKEN` | sim (prod) | — | token de bootstrap do role PRESIDENTE |
| `JWT_SECRET` | sim (prod) | — | assinatura de sessões |
| `STATIC_DIR` | não | `App/` | diretório do index.html golden |
| `CORE_GRPC_ENDPOINT` | não | — | endpoint gRPC do core Rust/Go; ausente = core embutido |
| `CHUNK_SIZE_DEFAULT` | não | 100 | 25-250 entidades por chunk |
| `SCOPE_DEFAULT` | não | COMPLETO | escopo inicial da UI |
| `BRANDING_URL` | não | interno | URL alternativa de branding |

### 6.2 Segredos

- Nenhum segredo em repositório, imagem ou tag de ambiente visível.
- Produção: secret manager (AWS Secrets Manager, GCP Secret Manager ou Vault).
- Rotação de `TOTP_SECRET` e `JWT_SECRET` a cada 90 dias, registrada em ata.
- O default de desenvolvimento usa o vetor de teste RFC 6238
  (`JBSWY3DPEHPK3PXP`) — proibido em produção; o servidor deve recusar
  inicialização com esse valor quando `NODE_ENV=production`.

---

## 7. IMPLANTAÇÃO EM CENÁRIO REAL (PASSO A PASSO)

### 7.1 Provisionamento

1. PostgreSQL 15+: criar schema com `001_agu_whitelabel.sql` (§3); usuário de
   aplicação com privilégio apenas nas tabelas do schema (sem superusuário).
2. Redis 7: instância dedicada, `maxmemory-policy noeviction`.
3. Nós de aplicação: 2+ réplicas atrás de load balancer; sticky session não é
   necessária (hub WS por réplica + resync via GET).
4. Core Rust/Go (se usado): serviço gRPC interno, sem exposição externa.

### 7.2 Proxy reverso (nginx)

```nginx
location /api/v2/ws {
    proxy_pass http://app_backend;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_buffering off;
}
location /api/v2/ {
    proxy_pass http://app_backend;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    limit_req zone=api burst=50 nodelay;
}
location / {
    proxy_pass http://app_static;
}
```

### 7.3 Carga de entidades

Para cenário real de demonstração, popular `entidade` com os quadros
fictícios: 513 deputados, 81 senadores e a corte conforme escopo. A geração
programática (nomes fictícios brasileiros, determinística por seed) deve ser
idêntica à usada no index.html golden para que os números batam entre demo
local e backend.

### 7.4 Publicação da config inicial

1. `POST /admin/split-config/draft` — cria rascunho a partir da config atual
   (equal split: 10000 bp divididos por N com maior resto).
2. Validar soma = 100.00% no banner da UI (invariante, não sugestão).
3. `POST .../submit` → PENDING_APPROVAL; `POST .../approve` (2ª assinatura se
   houver variação ≥ ±5 p.p.); `POST .../publish` com TOTP.
4. Timeout de 24h em PENDING_APPROVAL rejeita automaticamente (job periódico).

### 7.5 Checklist de go-live (demonstração técnica)

- [ ] Migrações aplicadas e versionadas
- [ ] Badge SIMULAÇÃO visível em todas as telas
- [ ] Disclaimer no footer e no modal de confirmação
- [ ] TLS ativo; WS atrás do mesmo domínio
- [ ] `TOTP_SECRET` de produção ≠ vetor de teste
- [ ] Benchmark executado com relatório anexado (`benchmark-report.md`)
- [ ] Testes §11 verdes no pipeline
- [ ] Backup do PostgreSQL com restore testado

---

## 8. SEGURANÇA E CONFORMIDADE

### 8.1 Controles

| Controle | Implementação |
|---|---|
| Autenticação | JWT curto (15min) + refresh; admin exige role PRESIDENTE |
| 2FA | TOTP RFC 6238 na publicação de config; janela ±1 tick |
| Segunda assinatura | Obrigatória para variação ≥ ±5 p.p. (500 bp) por entidade |
| RBAC | PUBLICO (leitura), COMITE (aprovação), PRESIDENTE (edição/publicação) |
| Rate limit | 100 req/min por IP público; 10 simulações/min por sessão |
| Idempotência | `txId` com SET NX no Redis; reenvio devolve o mesmo lote |
| READ_ONLY | Ativo durante simulação em curso; escritas de config respondem 409 |
| Auditoria | Toda ação (inclusive DENY) em `split_audit` com hash encadeado |
| Transporte | TLS 1.2+; HSTS; WS somente wss em produção |

### 8.2 LGPD

- Todos os nomes de entidades são **fictícios** e gerados por seed. Não usar
  nomes reais de parlamentares ou magistrados em nenhum ambiente.
- Não coletar dados pessoais de usuários além do mínimo de sessão; logs
  retidos por 30 dias, sem payload sensível.
- Base legal de tratamento: demo técnica com dados sintéticos (sem dados
  pessoais); registro de operação no relatório de impacto dispensável nesta
  condição, mas documentado no runbook.

### 8.3 Prevenção de uso indevido

- O endpoint `GET /whitelabel/branding` retorna `environment: SIMULATION` e o
  frontend exige esse valor; se um deploy servir outro ambiente, a UI exibe
  banner de bloqueio.
- Nenhum fluxo do sistema integra com SPI/Pix, banking ou movimentação real.
- A palavra SIMULAÇÃO não pode ser removida por configuração — somente por
  alteração de código, que é auditada no git.

---

## 9. OBSERVABILIDADE

### 9.1 Métricas mínimas (Prometheus ou equivalente)

| Métrica | Tipo | Alerta |
|---|---|---|
| `sim_duration_ms` (histograma por escopo) | histograma | p95 > SLA por 5min |
| `sim_first_chunk_ms` | histograma | p95 > 200ms |
| `ws_clients_connected` | gauge | queda abrupta |
| `ws_backpressure_pauses_total` | contador | crescimento sostenido |
| `audit_failures_total` | contador | > 0 — divergência de hash é incidente |
| `read_only_state` | gauge | 1 por > 60s inesperados |
| `pg_pool_wait_ms` | histograma | p95 > 50ms |

### 9.2 Logs estruturados

JSON por linha com: `ts, level, txId, actorId, rota, status, duration_ms`.
Nunca logar TOTP, tokens, segredos ou payloads completos de config.

### 9.3 Trilha de auditoria como fonte da verdade

A trilha `split_audit` (hash encadeado) é a referência de integridade. O job
de verificação contínua revalida a cadeia a cada 5 minutos; divergência emite
`audit_failed` no canal admin e abre incidente P1 automaticamente.

---

## 10. INTEGRAÇÃO DO WHITELABEL AGU

### 10.1 Boot de branding

O frontend carrega `GET /whitelabel/branding` antes de renderizar. Contrato:

```json
{
  "brandName": "AGU",
  "logoUrl": "/branding/logo-agu.svg",
  "colors": { "primary": "#1351B4", "secondary": "#FFCD07", "deep": "#0C326F" },
  "disclaimer": "Esta é uma SIMULAÇÃO da Advocacia-Geral da União. Nenhum valor é movimentado.",
  "environment": "SIMULATION"
}
```

Regras de aplicação visual completas em `design-system.md`. Resumo:

- Header com logomark SVG monocromático branco sobre azul AGU + badge
  "SIMULAÇÃO" em ouro `#FFCD07`.
- Botões primários: fundo azul AGU, hover `#0C326F`, chanfro Matrix mantido.
- Estado do sistema permanece semântico: verde auditado, âmbar processando,
  magenta falha, ciano dado vivo. Azul AGU nunca indica estado.
- Watermark diagonal "AGU · SIMULAÇÃO" a 6% de opacidade.

### 10.2 Troca de instituição (whitelabel real)

Para reaplicar o whitelabel a outra instituição:

1. Substituir `branding/branding.json` (nome, cores, logo, disclaimer).
2. Ajustar tokens CSS (§ `design-system.md`) — nenhuma mudança de componentes.
3. Revisar textos institucionais (header/footer) — componentes são agnósticos.

---

## 11. SOLUÇÃO DE PROBLEMAS COMUNS

| Sintoma | Causa provável | Correção |
|---|---|---|
| p95 acima do SLA no modo completo | hash serial (sem rayon) ou insert linha a linha | paralelizar hash; usar COPY/insert massa |
| primeiro chunk > 200ms | chunkSize muito alto ou persist antes do primeiro emit | emitir seq 0 antes de persistir o chunk |
| UI trava com 728 linhas | lista sem virtualização ou setState por chunk | react-virtuoso + buffer/rAF (hook `useSimulacao`) |
| soma ≠ 100.00% no admin | edição manual de bp sem maior resto | recalcular resíduo via `allocateByBp` antes de salvar |
| 409 persistente | READ_ONLY órfão após queda de processo | TTL do lock (30s) e limpeza no boot |
| cliente sem chunks | backpressure sem retomada | verificar ACK implícito e `read_timeout` do proxy |
| `audit_failed` no admin | alteração manual em ledger_event | tratar como incidente P1; restaurar do backup e auditar |

---

## 12. REFERÊNCIAS CRUZADAS

- Contrato de API: `api/openapi.yaml`
- Contrato WebSocket: `api/ws-contract.md`
- Design system: `design-system.md`
- Benchmark: `benchmark-report.md`
- Operação e incidentes: `runbook-operacional.md`
- Aceite de release: `checklist-aceite.md`
- Implementação de referência (Split Repasse base): `App/README.md`

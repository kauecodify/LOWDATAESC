# RUNBOOK OPERACIONAL — AGU SIMULAÇÃO DE REPASSE

Procedimentos operacionais para quem está de plantão. Sistema de simulação —
sem movimentação financeira real; incidentes são de disponibilidade,
integridade de auditoria e conformidade visual.

## 1. Classificação de incidentes

| Nível | Definição | Exemplos | Ação imediata |
|---|---|---|---|
| P1 | Integridade de auditoria comprometida | `audit_failed` no canal admin, cadeia de hash inválida | Congelar escritas (READ_ONLY), preservar evidência, escalar segurança |
| P2 | SLA de simulação violado de forma persistente | p95 > SLA por 15min, chunks não chegam | Verificar §3 e §4, escalar engenharia |
| P3 | Degradação parcial | WS reconectando em loop, lag de UI | Verificar §5, abrir ticket |
| P4 | Cosmético/conformidade | badge SIMULAÇÃO ausente em uma tela, watermark faltando | Corrigir em janela normal; release não pode sair sem badge |

## 2. Health check rápido

```bash
# Serviço
curl -fsS https://<host>/api/v2/health || echo "FALHA"

# Estado do sistema (read_only, versão)
curl -fsS https://<host>/api/v2/admin/status

# Último lote
psql "$DATABASE_URL" -c "SELECT tx_id, status, total_entidades, processadas,
  hash_raiz IS NOT NULL AS tem_raiz, elapsed_ms
  FROM simulacao_lote ORDER BY started_at LIMIT 5"
```

Nota: `/api/v2/health` e `/api/v2/admin/status` são os endpoints de sonda
herdados da base LOWDATAESC; manter compatibilidade.

## 3. Sintoma: simulação não completa (travada em processing)

1. Verificar `simulacao_lote.status` e `processadas`.
2. Se `processadas` congela num múltiplo do chunk: core parado — verificar
   logs do worker de hash (OOM de worker = reduzir paralelismo em 1).
3. Se `processadas = total` sem `completed`: falha ao emitir
   `split_completed` — verificar hub WS; reemitir evento a partir do lote
   (idempotente por `txId`).
4. Lote travado > 5min: marcar `failed` com reason `timeout`, liberar
   READ_ONLY (o lock tem TTL de 30s; se órfão, limpar manualmente a chave
   `readonly:<txId>` no Redis).

## 4. Sintoma: p95 acima do SLA

1. Confirmar hashing paralelo (não serial) — causa número 1.
2. Confirmar insert massa por chunk (não linha a linha).
3. Verificar `pg_pool_wait_ms` — se p95 > 50ms, aumentar pool ou mover
   persist para depois do primeiro emit.
4. Comparar com `benchmark-report.md` §6 (anti-padrões conhecidos).

## 5. Sintoma: clientes sem chunks / WS caindo

1. Verificar `read_timeout` do proxy para o path WS (mínimo 3600s) e
   `proxy_buffering off`.
2. Verificar backpressure: `ws_backpressure_pauses_total` crescendo
   sostenidamente indica clientes lentos — escalar réplicas do hub.
3. Reconexão do cliente deve fazer resync via `GET /simulacao/{txId}`;
   se o cliente não ressync, atualizar frontend.

## 6. Incidente P1: divergência de hash

1. `audit_failed` é sempre P1. NÃO reiniciar serviços antes de preservar
   evidência (dump de `ledger_event` e `split_audit` do lote afetado).
2. Congelar escritas: ativar READ_ONLY global.
3. Identificar se a divergência é de replay (código) ou alteração de dados
   (acesso indevido). `split_audit` encadeado responde quem/Quando/o quê.
4. Restaurar dados do backup mais próximo; auditar acesso ao banco.
5. Post-mortem obrigatório em 48h.

## 7. Manutenção rotineira

| Frequência | Tarefa |
|---|---|
| Contínua | job de verificação de cadeia (5min) emite `audit_failed` |
| Diária | backup PostgreSQL + teste de restore semanal |
| Semanal | revisar lotes `failed` e limpar lotes órfãos > 7 dias |
| Mensal | rodar benchmark completo e atualizar `benchmark-report.md` |
| 90 dias | rotação de `TOTP_SECRET` e `JWT_SECRET` |
| Por release | `checklist-aceite.md` completo |

## 8. Publicação de config (procedimento admin)

1. Criar rascunho a partir da config publicada.
2. Editar bp por entidade/carteira; banner valida soma = 100.00%.
3. Enviar para aprovação (PENDING_APPROVAL). Variação ≥ ±5 p.p. exige
   segunda assinatura (approve).
4. Publicar com TOTP. Timeout de 24h em PENDING_APPROVAL rejeita
   automaticamente.
5. Tentativas negadas (ESCROW removido, RETENCAO abaixo do mínimo, edição
   própria sem segunda assinatura) são auditadas com action=DENY — verificar
   timeline após qualquer bloqueio.

## 9. Contatos e escalonamento

- Plantão engenharia: canal interno de incidentes (preencher por deploy).
- Segurança da informação: P1 de auditoria — escala imediata.
- Guardião de conformidade AGU: qualquer remoção de badge/disclaimer.

## 10. Rollback

1. Reverter imagem para a tag anterior (deploy imutável, sem migrate
   destrutivo).
2. Migrações são aditivas: rollback de código nunca exige rollback de schema;
   se necessário, usar a migração inversa versionada.
3. Após rollback, rodar verificação de cadeia completa antes de liberar
   escritas.

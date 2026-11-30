# 04 — Matriz de Responsabilidades (RACI)

R = Responsável pela execução · A = Aprovador (com poder de veto) · C = Consultado · I = Informado

| Atividade | Originador (Banco/Empresa) | Gestor do FIDC | Comitê de Risco Independente | Custodiante/Escrow | Backoffice/Compliance | Órgãos Reguladores (BCB/CVM) |
|---|---|---|---|---|---|---|
| Gerar o crédito (originação) | **R** | I | I | I | I | I |
| Verificar lastro (registradoras, NF, duplicata) | R (fornece dados) | C | I | C | **A** (valida) | I |
| Reter risco (cotas subordinadas + prazo mínimo) | **R** | **A** | C | I (registra custódia) | I | **A** (fiscaliza) |
| Reportar retenção ao BCB (STA) | C | **R** | I | I | **A** (assina) | I (recebe) |
| Aprovar cessão da carteira | C | R (análise) | **A (veto)** | I | C | I |
| Liquidação via escrow | I | C | I | **R** (executa split) | A (supervisiona) | I |
| Split payment dos devedores (Pix → conta do fundo) | I (bloqueado de receber) | C | I | **R** | A | I |
| Pagar rendimentos aos cotistas | I | **R** (calcula waterfall) | C | **A** (executa split; só libera com INFLOW_REAL) | C | I |
| Auditoria de lastro (trimestral interna) | R (fornece dados) | C | **A** (auditoria independente) | C | R (executa) | I |
| Auditoria de lastro (anual externa) | C | C | C | C | **R** (contrata/acompanha) | **A** (supervisão final) |
| Relatório de Origem de Rendimento (mensal) | I | C | C | C | **R** (gera/assina) | **A** (recebe CVM/ANBIMA) |
| Monitoramento anti-Ponzi (CB1/CB6) | I | C | **A** (decide sobre alertas) | R (executa bloqueio) | R (reporta COAF/CVM) | I (recebe alertas) |
| Comunicação de operação suspeita (SISCOAF ≤ 24h) | I | I | C | I | **R** | A (recebe) |

### Regras de consistência da matriz

1. Uma mesma célula não pode acumular **R e A** entre áreas incompatíveis (SoD de `03`).
2. O originador é **sempre `I`** em "Pagar Rendimentos" e "Split payment": ele não pode constar no fluxo de caixa do fundo.
3. O Comitê aparece como **A** em toda atividade que altera risco, retenção ou limiares — a alteração de qualquer parâmetro de `rules/regras_circuit_breaker.json` sem ata do Comitê é rejeitada pelo motor (evento `GOVERNANCE_VIOLATION`).

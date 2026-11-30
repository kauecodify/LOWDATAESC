# 02 — Política de Retenção de Risco (BCB) e Integridade do Lastro

## 1. Retenção de Risco (Skin in the Game)

### Regra operacional

- O originador **retém no mínimo 15% do risco da carteira cedida**, na forma de **cotas subordinadas** do FIDC (primeira perda).
- Configuração viva em `rules/regras_circuit_breaker.json` → `retention.minRetentionPct` (inteiro em bps: `1500`). Ajustes regulatórios do BC são refletidos primeiro aqui, e o motor passa a travar automaticamente (CB4) — sem deploy de código.
- **Prazo mínimo de retenção:** o originador mantém a fatia por, no mínimo, `minHoldingDays` (baseline: 90 dias) antes da cessão; liquidação antecipada da retenção só com aprovação do Comitê e reporte ao BCB.

### Mecânica no sistema

1. Na cessão, o motor calcula `retainedCents = mulDivFloor(carteiraCents, minRetentionBps, 10000)` com BigInt (zero float — invariante I6 do `engine/`).
2. O originador adquire cotas subordinadas no valor de `retainedCents`; o registro é enviado à B3 (custódia de cotas) e reportado ao BCB via STA.
3. No waterfall (`FidcWaterfallEngine`), a subordinada **absorve o deficit** de remuneração do senior antes de qualquer distribuição ao originador. O originador só recebe rendimento **depois** dos cotistas seniores — a inversão da lógica de Ponzi.

### Congruência com invariantes

- I2 (`Σ cotas senior + subordinada + escrow = PL`) e I5 (conservação do waterfall) devem validar em toda cessão; violação = bloqueio pré-escrow.

## 2. Lastro Verificável

A cessão só é validada pelo sistema se houver comprovação simultânea de:

| Dimensão | Evidência | Verificação |
|---|---|---|
| Existência | Nota fiscal (XML SEFAZ), duplicata escritural | consulta à registradora (B3/CERC/TAG); status deve ser `registrado` e `disponivel` |
| Integridade | Hash SHA-256 do XML/NF | hash recalculado no ingest; divergência = rejeição |
| Titularidade | Cessionário atual na registradora | deve ser o FIDC (ou originador pré-cessão); `ja_cedido` = Hard Stop CB2 |
| Capacidade de pagamento | SCR (BCB) / score interno | devedor sem restrição impeditiva; concentração por sacado ≤ teto (I4) |
| Amostragem | Due diligence amostral trimestral | falha > 1% da amostra → CB2: carteira inteira devolvida, FIDC não compra |

## 3. Proibição de Rentabilidade Fixa

No regulamento do fundo e em todo material de captação:

1. É **terminantemente proibido** prometer rentabilidade fixa, garantida ou baseada em aportes de novos investidores.
2. Toda comunicação de performance usa a fórmula: *"rentabilidade passada não garante rentabilidade futura; os rendimentos derivam exclusivamente da performance do lastro de créditos"*.
3. O motor valida (CB5) que nenhum produto/termo de adesão contenha promessa de rentabilidade garantida — palavras-chave monitoradas: "garantido", "fixo", "rendimento assegurado", "50% ao mês", "sem risco".
4. Termos de adesão sem a cláusula de risco são rejeitados pelo sistema antes da entrada do cotista.

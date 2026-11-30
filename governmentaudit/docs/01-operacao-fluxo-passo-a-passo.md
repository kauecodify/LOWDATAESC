# 01 — Rito Operacional Obrigatório da Cessão de Crédito ao FIDC (Passo a Passo)

Toda operação de cessão de carteira ao FIDC segue este rito em 4 passos. A ordem é invariável: **nenhum passo pode ser pulado, atropelado ou executado pela mesma área que o anterior** (SoD — ver `03`).

## Passo 1 — Originação e Lastro (Sistema)

- A área de crédito da originadora gera o ativo (direito creditório).
- O sistema (`lastro-validator-service`, ver `08`) **obriga o upload das evidências**: nota fiscal (XML autorizado SEFAZ), duplicata escritural registrada, contrato/CCB conforme o ativo.
- O serviço consulta as registradoras de recebíveis (B3, CERC, TAG) por API.
- **Regra de ouro:** se a registradora retornar `status: nao_encontrado` ou `status: ja_cedido`, a transação é abortada (Hard Stop CB2). Sem registro verificável, não existe ativo para o pool.
- Resultado: ativo com selo `LASTRO_VERIFICADO` + hash SHA-256 das evidências gravado na trilha WORM.

## Passo 2 — Comitê Independente (Humano)

- O Comitê de Risco Independente (com membros externos, ver `03`) avalia a carteira proposta.
- **Poder de veto absoluto** sobre a originação/cessão.
- A área que originou o crédito **não pode votar** na aprovação da cessão (SoD).
- A ata do comitê é registrada na trilha imutável (`COMMITTEE_APPROVAL` / `COMMITTEE_VETO`).

## Passo 3 — Checagem de Retenção BCB (Sistema)

Antes de aprovar a venda da carteira, o motor calcula automaticamente:

1. **Fatia mínima retida:** o originador está retendo a fatia mínima exigida pelo BC (baseline operacional do módulo: **15% em cotas subordinadas** — valor configurável em `rules/regras_circuit_breaker.json`, `retention.minRetentionPct`, sempre ≥ exigência vigente do regulador)?
2. **Prazo mínimo de retenção:** o prazo mínimo de carência/holding antes da cessão foi cumprido (`retention.minHoldingDays`)?
3. **Forma da retenção:** a fatia está estruturada em **cotas subordinadas** (primeira perda), posicionadas à frente no waterfall de absorção (`FidcWaterfallEngine` do `engine/` — a subordinada cobre o deficit antes do senior)?

**Se qualquer resposta for não → a cessão ao FIDC é travada (CB4).** A comprovação é gerada em XML e enviada ao BCB via STA (ver `09`).

## Passo 4 — Liquidação (Escrow / Split Payment)

- O FIDC paga pela carteira via **conta escrow** (custodiante — Camada 6 de `dividapublica/`).
- Os pagamentos futuros dos devedores caem **diretamente na conta do fundo** via split payment (Pix — API BCB), **nunca no caixa da originadora**.
- O motor faz o split da receita: taxa de administração → taxa de performance → remuneração de cotistas senior → subordinada → residual, com aritmética inteira em centavos (invariantes I5/I6 do `engine/`).
- **Regra anti-Ponzi (CB1/CB6):** o pagamento de rendimento aos cotistas só é liberado se coberto pelo `INFLOW_REAL` (juros + amortizações arrecadados do lastro) do período. Novos aportes **nunca** financiam rendimento.

## Fluxo resumido

```
[Originador] --gera ativo--> [Passo 1: lastro-validator] --LASTRO_VERIFICADO--> [Passo 2: Comitê (veto)]
                                                                                      |
                                                                              aprovado (ata)
                                                                                      v
                                                     [Passo 3: retenção BCB (CB4)] --OK--> [Passo 4: escrow + split]
                                                                                                     |
                                                            devedores pagam --> conta escrow do FIDC --> waterfall
                                                                                                     |
                                                            INFLOW_REAL cobre payout? --não--> CB1/CB6 bloqueia
```

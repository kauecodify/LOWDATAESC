# 07 — Relatório de Origem de Rendimento (mensal — cotistas, CVM, ANBIMA)

Relatório obrigatório produzido pelo `yield-engine-service` e consolidado pelo Backoffice/Compliance. Evidência definitiva de que o rendimento distribuído nasce do lastro — e não de novos cotistas.

## 1. Demonstrativo da "Água" (origem de cada centavo)

Cada centavo distribuído no mês é classificado em **duas linhas excludentes**:

| Linha | Descrição | Valor permitido para rendimento |
|---|---|---|
| `RECEITA_REAL` | Juros e amortizações pagos pelos devedores do lastro, arrecadados na conta escrow do fundo | única fonte de rendimento |
| `APORTE_DE_CAPITAL` | Dinheiro novo de cotistas (integralização de cotas) | **R$ 0,00 para fins de rendimento** — vai integralmente à conta de capital segregada |

### Regra de ouro

> Se a linha `APORTE_DE_CAPITAL` for maior que **R$ 0,00** para fins de pagamento de rendimento, o relatório acusa **ALERTA CRÍTICO de esquema de pirâmide**; o Comitê de Risco é notificado imediatamente e o Compliance reporta à CVM e ao COAF (CB6 + CB1).

## 2. Estrutura do relatório mensal (JSON canônico)

```json
{
  "competencia": "2026-11",
  "fundoCnpj": "12.345.678/0001-99",
  "linhasReceitaCents": {
    "receitaRealCents": {
      "jurosRecebidosCents": 15000000,
      "amortizacoesRecebidasCents": 30000000,
      "totalInflowRealCents": 45000000
    },
    "aporteDeCapitalCents": {
      "novosAportesCents": 40000000,
      "usadoParaRendimentoCents": 0,
      "destino": "CONTA_CAPITAL_ESCROW"
    }
  },
  "distribuicaoCents": {
    "taxaAdministracaoCents": 450000,
    "taxaPerformanceCents": 900000,
    "rendimentoCotasSeniorCents": 30000000,
    "rendimentoCotasSubordinadasCents": 13650000,
    "totalOutflowCents": 45000000,
    "cobertoPorInflowReal": true
  },
  "taxasBps": {
    "rendimentoPagoBpsSobrePl": 90,
    "jurosLastroArrecadadoBpsSobreCarteira": 95,
    "diferencaBps": -5
  },
  "circuitBreakers": {
    "CB1_estado": "CLOSED",
    "ciclosConsecutivosOutflowAcimaInflow": 0
  },
  "auditoria": {
    "trilhaWormHeadHash": "0x7912df75ed3e8c50...",
    "recebiveisAmostrados": 512,
    "taxaFalhaAmostralPct": 0.19,
    "parecerAuditoriaExternaAno": "SEM_RESSALVAS_2025"
  },
  "declaracao": "Nenhum rendimento distribuído neste período teve origem em aportes de capital. Contribuição de novos aportes para rendimento: R$ 0,00."
}
```

## 3. KPIs monitorados (Painel Compliance + Grafana)

| KPI | Fórmula | Limite |
|---|---|---|
| Cobertura de rendimento | `INFLOW_REAL / OUTFLOW` | ≥ 1,00 em todo ciclo; < 1,00 por 1 ciclo = aviso; 2 ciclos = CB1 |
| Origem do rendimento | `usadoParaRendimentoCents / totalOutflowCents` | aporte = 0,00 sempre |
| Taxa de falha amostral de lastro | `falhas / amostra` | ≤ 1% (acima = CB2) |
| Concentração por sacado/originador | `exposição / carteira` | teto I4 do `engine/` |
| Idade média do lastro vs. prazo | `recebíveis vencidos / total` | alerta > 5% |
| Latência do interceptor | `compliance_check_latency_ms` | < 10 ms (p99) |

## 4. Destinatários e prazos

| Destinatário | Canal | Prazo |
|---|---|---|
| Cotistas (portal + e-mail) | dashboard realtime + PDF assinado | até o dia 10 do mês seguinte |
| CVM | SIN/SED (API autenticada e-CNPJ) | calendário regulatório vigente |
| ANBIMA | MIF (dados diários de cota/PL/rentabilidade) | D+1 de cada dia útil |
| Comitê de Risco | ata automática com anomalias do mês | junto ao fechamento |
| BCB | STA (XML de retenção/cessão quando houver) | no fechamento de cada cessão |

O relatório é assinado digitalmente (e-CNPJ do compliance officer) e o hash SHA-256 do JSON canônico é registrado na trilha WORM — qualquer edição posterior é detectável.

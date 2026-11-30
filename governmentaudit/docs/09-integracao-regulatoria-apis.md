# 09 — Integração Regulatória: BCB, CVM, ANBIMA, COAF

Os órgãos de controle não expõem REST aberto: a comunicação ocorre por **web services regulamentados, arquivos CNAB/XML ou APIs autenticadas com certificado digital e-CNPJ A1/A3 (mTLS)**. Os conectores (`regulatory-apis`) rodam **assíncronos em filas de background** — nunca no caminho crítico da transação.

## 1. Banco Central do Brasil (BCB)

| Canal | Uso | Como funciona |
|---|---|---|
| **Sisbacen / STA** (Sistema de Transferência de Arquivos) | Envio de Retenção de Risco | a cada fechamento de cessão, o motor gera XML com operação + fatia retida + prazo cumprido e envia via STA |
| **SCR** (Sistema de Informações de Crédito) | Consulta de lastro | valida se o CPF/CNPJ do devedor do pool possui o crédito registrado no sistema financeiro nacional |
| **Pix / DICT** (API BCB) | escrow-split-service | valida chaves de recebimento e realiza segregação imediata — o dinheiro do devedor nunca passa pela conta da originadora |

## 2. CVM (Comissão de Valores Mobiliários)

| Canal | Uso | Como funciona |
|---|---|---|
| **SIN** (Sistema de Informações de Fundos) | Relatório de Origem de Rendimento | dados gerados pelo `yield-engine-service` enviados em JSON/XML; movimentação atípica → alerta ao Compliance, obrigado a reportar |
| **SED** (Sistema de Envio de Documentos) | Documentos do fundo | regulamento, relatórios de auditoria, atas do Comitê |
| **B3 (custódia de cotas)** | Registro das cotas | cotas subordinadas (retenção de risco) e seniores registradas |

## 3. ANBIMA (Autorregulação)

| Canal | Uso |
|---|---|
| **MIF** (Módulo de Informações de Fundos) | envio diário de cota, patrimônio líquido e rentabilidade; validação da Política de Suitability (fundo vendido apenas a investidores qualificados) |

## 4. COAF (SISCOAF)

| Canal | Uso |
|---|---|
| **SISCOAF** (web service) | **Comunicação de Operação Suspeita em até 24 horas** quando o motor detecta fluxo anômalo (aportes de múltiplos CPFs sem lastro aparente; CB1 acionado) |
| KYC/AML | consulta listas restritivas (OFAC, CEIS/CNEP, PEPs) e cruza com SISCOAF antes de permitir entrada de investidor no pool |

## 5. Payload de alerta anti-Ponzi (SISCOAF)

Gerado automaticamente quando CB1/CB6 disparam:

```json
{
  "operacao": "ALERTA_ANOMALIA_POOL",
  "fundo_cnpj": "12.345.678/0001-99",
  "data_analise": "2026-11-30",
  "inflow_lastro": 150000.00,
  "outflow_investidores": 500000.00,
  "novos_aportes": 400000.00,
  "status_motor": "BLOQUEADO_POR_CIRCUIT_BREAKER",
  "motivo": "Rendimento distribuído supera arrecadação real de crédito. Indício de retroalimentação com novos aportes.",
  "acao_requerida": "AUDITORIA_URGENTE_E_COMUNICACAO_COAF"
}
```

## 6. Matriz de Certificados e Vault

Cada regulador exige certificado digital próprio (e-CNPJ A1/A3). Gestão obrigatória via **Vault** — nenhum certificado/senha em código, repositório ou variável de ambiente de imagem:

| Órgão/Infra | Certificado | Validade típica | Armazenamento |
|---|---|---|---|
| BCB (STA/SCR/Pix) | e-CNPJ A1/A3 ICP-Brasil + chave Pix | A1: 1 ano / A3: até 3 anos | Vault KV v2, rotação automática 30 dias antes do vencimento |
| CVM (SIN/SED) | e-CNPJ A1/A3 do compliance officer | idem | Vault com política de acesso por role (só o serviço de reporte lê) |
| ANBIMA (MIF) | credencial + certificado de transporte | anual | Vault |
| SISCOAF (COAF) | certificado de comunicação designado | conforme COAF | Vault |
| B3/CERC/TAG (registradoras) | mTLS corporativo | anual | Vault |

Controles: acesso auditar (audit log do Vault), uso em memória apenas (nunca em disco do serviço), alarme de expiração (Grafana), teste de revogação trimestral.

## 7. Fluxo de dados completo (motor ↔ reguladores)

1. **Entrada do ativo:** originador envia duplicata → `lastro-validator-service` chama B3/CERC → confirma integridade.
2. **Retenção:** motor calcula 15% → originador compra cotas subordinadas.
3. **Reporte regulatório:** motor envia XML via STA (BCB) registrando retenção e cessão das cotas seniores.
4. **Monitoramento anti-fraude:** `yield-engine-service` processa recebimentos diários; rendimento originado em aportes → bloqueio + JSON de alerta ao SISCOAF.
5. **Relatório CVM:** fim do mês → dados consolidados para SIN (CVM) e MIF (ANBIMA), atestando conformidade do fundo.

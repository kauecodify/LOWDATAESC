# 05 — Fluxograma de Aprovação de Cessão de Crédito

```mermaid
flowchart TD
    A[Originador submete carteira] --> B[Passo 1: lastro-validator-service]
    B --> C{Registradora confirma\nexistência, integridade, titularidade?}
    C -- nao_encontrado / ja_cedido --> X1[CB2: HARD STOP\nCarteira devolvida ao originador\nEvento LASTRO_REJECTED na trilha]
    C -- ok --> D{Due diligence:\nfalha amostral <= 1%?}
    D -- falha > 1% --> X1
    D -- ok --> E[Ativo selado LASTRO_VERIFICADO\nhash SHA-256 na trilha WORM]
    E --> F[Passo 2: Comitê de Risco Independente]
    F --> G{Comitê aprova?\n(originação NÃO vota)}
    G -- veto --> X2[COMMITTEE_VETO\nFim do processo]
    G -- aprova --> H[Passo 3: checagem retenção BCB]
    H --> I{fatia retida >= 15%\nem cotas subordinadas?}
    I -- não --> X3[CB4: cessão travada\nRetenção insuficiente]
    I -- sim --> J{prazo mínimo de\nretenção cumprido?}
    J -- não --> X3
    J -- sim --> K{SCR/BCB e limites\nde concentração OK? I4}
    K -- não --> X4[Carteira rejeitada\npor risco de sacado]
    K -- sim --> L[CESSAO_APROVADA\nXML de retenção enviado ao BCB via STA]
    L --> M[Passo 4: liquidação\nFIDC paga via conta escrow]
    M --> N[Cotas subordinadas do originador\nregistradas na B3]
    N --> O[Devedores pagam via Pix\nsplit direto para conta do fundo]
    O --> P{INFLOW_REAL cobre\npayout aos cotistas?}
    P -- não --> Q[CB1/CB6: payout bloqueado\nalerta Comitê + SISCOAF se 2 ciclos]
    P -- sim --> R[Waterfall: admin → performance →\nsenior → subordinada → residual]
    R --> S[Relatório mensal de origem de rendimento\nCVM SIN + ANBIMA MIF]
```

## Versão ASCII (referência rápida)

```
Originador ─> [1. LASTRO] ─falha─> CB2 HARD STOP (devolve carteira)
                  │ ok
                  v
              [2. COMITÊ] ─veto─> COMMITTEE_VETO (fim)
                  │ aprova
                  v
              [3. RETENÇÃO BCB] ─fatia/prazo insuficiente─> CB4 travado
                  │ ok
                  v
              [4. ESCROW/SPLIT] ─> cotas subordinadas registradas ─> Pix direto ao fundo
                  │
                  v
        INFLOW_REAL >= payout? ─não─> CB1/CB6 bloqueia + alerta
                  │ sim
                  v
        Waterfall (I5) ─> relatório mensal CVM/ANBIMA (origem de rendimento)
```

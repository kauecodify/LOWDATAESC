# 03 — Governança de Negócios: Comitê Independente, Segregação de Funções (SoD) e Auditoria Contínua

## 1. Comitê de Risco Independente

### Composição

- Mínimo 5 membros; **ao menos 2 externos e independentes** (sem vínculo empregatício ou societário com originadores/gestor).
- Perfil exigido: risco de crédito, compliance regulatório, auditoria contábil.
- Mandato anual com renovação avaliada pela auditoria externa.

### Poderes

1. **Poder de veto absoluto** sobre a originação/cessão de qualquer carteira ao FIDC (Passo 2 do rito).
2. Poder de **congelamento preventivo** da operação (aciona CB1/CB2 manualmente).
3. Poder de exigir due diligence amostral ampliada a qualquer tempo.
4. Aprovação obrigatória (quórum: maioria simples **com ao menos 1 voto externo favorável**) para:
   - alteração de `retention.minRetentionBps` ou `minHoldingDays`;
   - alteração dos limiares de circuit breaker (`rules/regras_circuit_breaker.json`);
   - qualquer exceção de processo (exceções de retenção/prazo são **proibidas por padrão**).

### Registro

Toda deliberação gera `COMMITTEE_APPROVAL`, `COMMITTEE_VETO` ou `COMMITTEE_FREEZE` na trilha imutável (WORM), com hash SHA-256 encadeado e ata assinada digitalmente (e-CNPJ dos membros).

## 2. Segregação de Funções (SoD)

**Nenhuma área pode acumular dois dos papéis abaixo:**

| Papel | Descrição | Não pode também ser |
|---|---|---|
| Originação | gera o crédito, fornece evidências de lastro | Aprovação de cessão; Auditoria de lastro |
| Aprovação de cessão | analisa e aprova a entrada da carteira no FIDC | Originação; Auditoria de lastro |
| Auditoria de lastro | valida existência/integridade/titularidade dos recebíveis | Originação; Aprovação de cessão |
| Liquidação/Custódia | executa escrow e split | Aprovação de cessão (decisória) |
| Compliance regulatório | reportes BCB/CVM/ANBIMA/COAF | Originação |

No sistema, a SoD é aplicada por **matrícula/fingerprint**: o mesmo operador não possui credenciais em dois papéis incompatíveis; o motor rejeita (`SOD_VIOLATION`) qualquer fluxo em que o aprovador da cessão tenha assinado a originação do mesmo ativo. A trilha registra quem fez o quê, quando e com qual dispositivo (Camada 2 de `dividapublica/`).

## 3. Auditoria de Lastro Contínua

| Frequência | Executor | Escopo | Evidência |
|---|---|---|---|
| Diária (automática) | Motor (`yield-engine-service`) | cruzamento recebíveis × registradoras × caixa arrecadado | eventos `LASTRO_CHECK_OK`/`LASTRO_CHECK_FAIL` |
| Mensal | Backoffice (área independente da originação) | conciliação caixa escrow × fluxo contratual dos recebíveis | relatório de conciliação assinado |
| **Trimestral (interna)** | Auditoria interna + amostragem estatística | existência e geração de caixa real dos recebíveis amostrados (mín. 10% da carteira ou 100 ativos, o que for maior) | parecer interno com taxa de falha; > 1% dispara CB2 |
| **Anual (externa)** | Auditoria independente contratada | atesto integral do pool, da retenção de risco e dos controles | parecer externo encaminhado à CVM com o relatório anual |

Fluxos de caixa dos recebíveis auditados são comparados aos pagamentos distribuídos: **o histórico completo de "origem de rendimento" fica disponível à auditoria na trilha WORM** (ver `07`).

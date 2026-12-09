# LOWDATAESC · SPLIT REPASSE · MATRIX 2077

Sistema full-stack com 2 painéis integrados em tempo real:

- **Painel público**: tabela de deputados (saldo em centavos + LED de auditoria),
  motor de split (75% líquido / 17% retenção / 7.5% escrow / 0.5% taxa auditoria),
  ledger em tempo real via WebSocket, saldo consolidado animado e barra de
  distribuição empilhada neon.
- **Painel Admin (PRESIDENTE, 2FA obrigatório)**: editor de percentual por deputado
  (slider + input em bp), sub-divisão por carteira (LIQUIDA, RETENCAO, ESCROW,
  FUNDO_PARTIDARIO, TAXA, CUSTOM), fluxo `DRAFT → PENDING_APPROVAL → PUBLISHED/REJECTED`,
  segunda assinatura para ±5 p.p., timeout de 24h com auto-rejeição, simulador de
  impacto, diff visual, trilha de auditoria com hash encadeado e bloqueio READ_ONLY
  durante repasse em voo.

Toda aritmética monetária é em **centavos inteiros + basis points** (nunca float).

## Estrutura

```
App/
├── index.html            # golden reference single-file (abre e funciona sem build)
├── backend/              # API Node (node:http) + WebSocket + engine + stores + testes
├── frontend/             # SPA React + Vite + Tailwind (design system Matrix 2077)
├── specs/openapi.yaml    # OpenAPI 3.1
└── docs/ws-contract.md   # contrato WebSocket (eventos + reconexão)
```

## Backend

### Requisitos
Node >= 20. PostgreSQL opcional — sem `DATABASE_URL` o sistema roda com store
em memória já semeada com 12 deputados.

### Setup

```bash
cd App/backend
npm install
npm run dev            # PORT=8787 por padrão
```

Variáveis de ambiente:

| Variável        | Default | Descrição |
|-----------------|---------|-----------|
| `PORT`          | `8787`  | Porta HTTP |
| `DATABASE_URL`  | —       | Postgres; ausente = InMemoryStore |
| `TOTP_SECRET`   | `JBSWY3DPEHPK3PXP` (dev) | Segredo TOTP; **obrigatório em produção** (`NODE_ENV=production` sem segredo falha o boot) |
| `ADMIN_TOKEN`   | —       | Se definido, rotas `/v2/admin/*` exigem `Authorization: Bearer <token>` |
| `STATIC_DIR`    | pasta pai (App) | Diretório servido como estático na raiz `/` |

O servidor serve `App/index.html` na raiz: abrir `http://localhost:8787` entrega o
painel completo (público + admin) já conectado à API e ao WebSocket.

### Migrações (produção)

```bash
cd App/backend
DATABASE_URL=postgres://... npm run migrate
```

### Testes

```bash
cd App/backend
npm test
```

Suítes: money (maior resto), hash (cadeia SHA-256), totp (RFC 6238),
guardrails (37 verificações: ESCROW mínimo, RETENCAO mínima, auto-edição do
presidente, DENY auditado, segunda assinatura, timeout) e API (integração HTTP+WS
real: 409 READ_ONLY, 422 validações, 403 sem TOTP/sem approve).

## Frontend React

```bash
cd App/frontend
npm install
npm run dev            # Vite em 5173, proxy /v2 -> localhost:8787 (WS incluído)
npm run build          # typecheck + build de produção
```

## Golden reference (sem build)

`App/index.html` é autossuficiente (Google Fonts + Web Crypto + JS nativo) e replica
os dois painéis com a camada whitelabel AGU (azul #1351B4 + ouro #FFCD07, logomark,
badge SIMULAÇÃO obrigatório, watermark e disclaimer) sobre a estética Matrix 2077.
Contém todas as entidades: 513 deputados + 81 senadores + corte (11 STF ou 134
tribunais superiores: STJ 33, TST 27, TSE 7, STM 15, CNJ 15, CNMP 17, TCU 9),
pool default de R$ 100.000.000.000,00 com streaming em chunks, lista virtualizada,
aritmética exata em centavos (BigInt no maior resto) e Merkle root do lote.
Funciona de duas formas:

- **Servido pelo backend** (`http://localhost:8787/`): conecta na API real e no
  WebSocket `/v2/ws`, com reconexão em backoff 1s→30s (teto 5 tentativas) e ressync
  de ledger.
- **Arquivo solto / backend ausente**: entra em modo demo local com as 728
  entidades fictícias (nomes determinísticos por seed), split local com hashes
  SHA-256 reais por perna, breakdown por bloco e micro-variações de saldo.

No modo demo, o TOTP de publicação é `123456`. Em produção use um app autenticador
com `TOTP_SECRET` do backend. Documentação completa do whitelabel em
`whitelabel/agu/manual-tecnico.md`.

## Política de segurança e guardrails

- **2FA obrigatório** para publicar (TOTP RFC 6238, janela ±1 passo).
- **Segunda assinatura** (approver != creator) exigida quando qualquer percentual
  varia ±5 p.p. ou quando o presidente edita o próprio percentual.
- **ESCROW** mínimo de 0.5% por deputado, não removível.
- **RETENCAO** com piso legal proporcional (5% do percentual do deputado).
- Toda tentativa negada é auditada com `action=DENY` (campo, de → para, hash encadeado).
- **READ_ONLY** durante repasse pendente/processando; tentativas recebem `409`.
- Timeout de 24h em `PENDING_APPROVAL` gera auto-rejeição (job com checagem periódica).
- Rotas admin aceitam bearer token opcional via `ADMIN_TOKEN` (habilitar em produção).
- Nunca commitar segredos: `TOTP_SECRET` e `ADMIN_TOKEN` apenas via ambiente.

## Deploy

1. Provisione PostgreSQL e rode `npm run migrate`.
2. Defina `NODE_ENV=production`, `TOTP_SECRET` (e `ADMIN_TOKEN`).
3. `npm run build` no backend não é necessário (ts-node) — use `npm start` atrás de
   um proxy TLS (o WS usa `wss://` automaticamente quando a página é `https`).
4. Opcional: `cd App/frontend && npm run build` e sirva `dist/` via `STATIC_DIR`.

## Critérios de aceite

- Soma de percentuais = 100.00% (maior resto, sem perda de centavo).
- Toda alteração de config auditada com hash encadeado SHA-256.
- Publicação exige 2FA (2ª assinatura se ±5 p.p.).
- Painel entra em READ_ONLY durante operações ativas.
- Mudanças refletem no painel público em < 1s via WebSocket.
- Acessibilidade: status ícone + texto (nunca só cor), `aria-live` no ledger,
  foco visível, `prefers-reduced-motion` desliga animações, `tabular-nums` em dinheiro.
- Reconexão WS com backoff + ressync de ledger.
- `App/index.html` abre e funciona sem build.

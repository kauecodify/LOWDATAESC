# DESIGN SYSTEM — AGU WHITELABEL × MATRIX 2077

Versão 2.0. Identidade institucional da Advocacia-Geral da União aplicada
sobre a estrutura HUD Matrix 2077 do LOWDATAESC SPLIT REPASSE.

> Toda tela exibe o badge "SIMULAÇÃO" em ouro. Nenhum ajuste visual pode
> ocultar o badge, o watermark ou o disclaimer.

---

## 1. TOKENS (tokens.css)

```css
:root {
  /* AGU institucional (whitelabel) */
  --agu-blue:#1351B4; --agu-blue-deep:#0C326F; --agu-gold:#FFCD07; --agu-white:#FFF;
  /* Matrix HUD (estrutura) */
  --bg-void:#04060B; --bg-panel:#0A0F1A; --bg-elevated:#111828; --grid-line:#1A2438;
  /* Estado (semântico) */
  --state-ok:#39FF14; --state-pending:#FFB000; --state-fail:#FF003C; --state-live:#00E5FF;
  /* Texto */
  --text-primary:#E8F0FF; --text-dim:#6B7A99; --text-muted:#3A4A6B;
  /* Tipografia */
  --font-hud:'Chakra Petch','Rajdhani',sans-serif;
  --font-mono:'JetBrains Mono','Share Tech Mono',monospace;
  --font-body:'Rajdhani','Inter',sans-serif;
  --font-brand:'Rawline','Inter',sans-serif;
  /* Efeitos */
  --glow-agu:0 0 24px rgba(19,81,180,.35);
  --glow-gold:0 0 24px rgba(255,205,7,.25);
  --glow-live:0 0 24px rgba(0,229,255,.20);
  --glow-fail:0 0 24px rgba(255,0,60,.30);
}

.hud-title{font-family:var(--font-hud);font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.hud-label{font-family:var(--font-hud);font-weight:500;letter-spacing:.10em;text-transform:uppercase;font-size:11px;color:var(--text-dim)}
.hud-value{font-family:var(--font-mono);font-variant-numeric:tabular-nums}
.brand-agu{font-family:var(--font-brand);font-weight:700;letter-spacing:.02em}

body::before{content:'';position:fixed;inset:0;pointer-events:none;z-index:-1;
  background-image:linear-gradient(var(--grid-line) 1px,transparent 1px),
    linear-gradient(90deg,var(--grid-line) 1px,transparent 1px);
  background-size:40px 40px;opacity:.3}
body::after{content:'';position:fixed;inset:0;pointer-events:none;z-index:9999;
  background:repeating-linear-gradient(0deg,rgba(0,229,255,.02) 0 1px,transparent 1px 3px)}

@keyframes glitch{0%,100%{transform:translate(0)}20%{transform:translate(-2px,1px)}
  40%{transform:translate(2px,-1px)}60%{transform:translate(-1px,-2px)}80%{transform:translate(1px,2px)}}
.glitch{animation:glitch 220ms steps(2) infinite}

@media (prefers-reduced-motion:reduce){
  .glitch,[class*="animate-"]{animation:none!important}
  *{transition-duration:1ms!important}
}
```

## 2. TAILWIND (tailwind.config.js)

```js
module.exports = {
  content: ['./index.html','./src/**/*.{js,jsx,ts,tsx}'],
  theme: { extend: {
    colors: {
      agu: { blue:'#1351B4', deep:'#0C326F', gold:'#FFCD07', white:'#FFFFFF' },
      void:'#04060B', panel:'#0A0F1A', elevated:'#111828', grid:'#1A2438',
      state: { ok:'#39FF14', pending:'#FFB000', fail:'#FF003C', live:'#00E5FF' },
      primary:'#E8F0FF', dim:'#6B7A99', muted:'#3A4A6B',
    },
    fontFamily: {
      hud:['Chakra Petch','Rajdhani','sans-serif'],
      mono:['JetBrains Mono','Share Tech Mono','monospace'],
      body:['Rajdhani','Inter','sans-serif'],
      brand:['Rawline','Inter','sans-serif'],
    },
    boxShadow: {
      'glow-agu':'0 0 24px rgba(19,81,180,.35)',
      'glow-gold':'0 0 24px rgba(255,205,7,.25)',
      'glow-live':'0 0 24px rgba(0,229,255,.20)',
      'glow-fail':'0 0 24px rgba(255,0,60,.30)',
    },
  }}, plugins: [],
};
```

## 3. SEMÂNTICA DE COR (regra de ouro)

| Cor | Significado | Permitido para | Proibido para |
|---|---|---|---|
| `--agu-blue` | ação institucional | botões primários, header | estado, valores |
| `--agu-gold` | destaque AGU | badge SIMULAÇÃO, valores monetários de destaque, botões secundários | estado de falha |
| `--state-ok` (verde) | auditado | LED ok, hash validado | botões primários |
| `--state-pending` (âmbar) | processando | LED pendente, progresso | erro |
| `--state-fail` (magenta) | falha | LED fail, glitch, fundo de erro | destaque de valor |
| `--state-live` (ciano) | dado vivo | saldos atualizando, streaming | decoração estática |

Azul AGU nunca comunica estado; verde/âmbar/magenta nunca comunicam ação
institucional. Ouro AGU indica destaque institucional e valores monetários.

## 4. COMPONENTES DE MARCA

### 4.1 AguHeader

- Logomark SVG monocromático branco sobre faixa `--agu-blue` (ver
  `branding/logo-agu.svg`).
- Nome "Advocacia-Geral da União" em `--font-brand`, subtítulo do sistema em
  `--font-hud` uppercase tracking .08em.
- Badge "SIMULAÇÃO" obrigatório: fundo transparente, borda e texto
  `--agu-gold`, uppercase, tracking .12em.
- Relógio de sessão e indicador de conexão (`connection_state`) à direita.

### 4.2 AguFooter

Texto fixo: "Advocacia-Geral da União · Sistema de Simulação de Repasse ·
v2.0 · Ambiente Não-Produtivo" + disclaimer completo: "Esta é uma SIMULAÇÃO.
Nenhum valor é movimentado. Dados fictícios para fins de demonstração técnica."

### 4.3 SimulationBadge

Componente isolado, usado no header, no modal de confirmação e na tela de
admin. Acessível: `role="status"` com texto legível por leitor de tela.

### 4.4 Watermark

"AGU · SIMULAÇÃO" diagonal, `--text-muted` a 6% de opacidade, SVG pattern
repetido em `body` atrás do conteúdo. Nunca sobre texto monetário.

## 5. BOTÕES

| Variante | Estilo | Uso |
|---|---|---|
| primária (agu) | fundo `--agu-blue`, texto branco, hover `--agu-blue-deep`, chanfro Matrix (clip-path) | EXECUTAR SIMULAÇÃO, PUBLICAR |
| secundária (gold) | borda `--agu-gold`, texto `--agu-gold`, fundo transparente | SALVAR RASCUNHO, CANCELAR |
| perigosa | borda `--state-fail`, texto `--state-fail` | ações destrutivas de demo |
| fantasma | borda `--grid-line`, texto `--text-dim` | filtros, toggles |

Regras: altura mínima 40px; foco visível 2px `--state-live` com offset 2px;
disabled reduz opacidade e mantém contraste do label; nunca usar cor sozinha
para comunicar disabled (adicionar atributo `disabled` e texto).

## 6. NÚMEROS E VALORES

- `font-variant-numeric: tabular-nums` em TODOS os valores monetários —
  obrigatório, evita "pulo" de dígito no streaming.
- Valores vivos (streaming, saldo): `--state-live` ciano.
- Valores de destaque (pool total): `--agu-gold` ouro.
- Valores auditados: `--state-ok` verde.
- Formato sempre `fmtBRL` (pt-BR, R$) e `fmtBp` para percentuais.
- Glitch nunca em número em repouso — apenas loading/erro, e desligado com
  `prefers-reduced-motion`.

## 7. STATUS (NUNCA SÓ COR)

Cada status exibe os três canais: glifo + cor + texto.

| Status | Glifo | Cor | Texto |
|---|---|---|---|
| ok/auditado | `●` | `--state-ok` | AUDITADO |
| pending | `▲` | `--state-pending` | PROCESSANDO |
| fail | `■` | `--state-fail` | FALHA |
| live | `◆` | `--state-live` | AO VIVO |

## 8. ACESSIBILIDADE (WCAG AA)

- Contraste mínimo 4.5:1 para texto; valores grandes 3:1. `--text-dim` sobre
  `--bg-panel` passa AA para labels; não usar `--text-muted` para texto útil.
- `aria-live="polite"` no container do ledger streaming — anuncia chunks sem
  interromper o leitor de tela.
- Navegação por teclado completa: tabs, sliders (setas), modal 2FA (foco
  automático no campo, Enter confirma, Esc cancela, foco preso no modal).
- `prefers-reduced-motion` desliga glitch, scanline animation, chuva e
  transições (ver tokens §1).
- axe-core: zero violações críticas obrigatório no pipeline.

## 9. LAYOUT

- Fundo `--bg-void`, painéis `--bg-panel` com borda 1px `--grid-line` e
  cantos chanfrados opcionais (clip-path).
- Grid da view Simulação: controles em 3 colunas; summary em 4 colunas;
  ledger ocupa largura total com altura fixa virtualizada (520px).
- Grid da view Admin: `300px | 1fr | 340px`.
- Responsivo: colunas colapsam para empilhadas abaixo de 1024px; a tabela
  virtualizada mantém altura fixa.

## 10. CHECKLIST DE CONFORMIDADE VISUAL

- [ ] Badge SIMULAÇÃO visível em todas as telas
- [ ] Disclaimer no footer e no modal de confirmação
- [ ] Logomark AGU monocromático no header
- [ ] tabular-nums em todo valor monetário
- [ ] Status com glifo + cor + texto (não só cor)
- [ ] Glitch somente em loading/erro
- [ ] Foco visível ciano 2px em todos os controles
- [ ] prefers-reduced-motion respeitado
- [ ] Sem emojis em nenhum texto da UI

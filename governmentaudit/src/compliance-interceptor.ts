import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type EngineEventType =
  | 'CREDITO_CEDIDO'
  | 'PAGAMENTO_PARCELA_LASTRO'
  | 'PAGAMENTO_RENDIMENTO'
  | 'NOVO_APORTE'
  | 'TRANSFERENCIA_ESCROW';

export type BreakerId = 'CB1' | 'CB2' | 'CB3' | 'CB4' | 'CB5' | 'CB6';
export type BreakerState = 'CLOSED' | 'HALF_OPEN' | 'OPEN';
export type RetencaoForma = 'COTA_SUBORDINADA';
export type LastroStatus = 'registrado' | 'disponivel' | 'nao_encontrado' | 'ja_cedido';
export type RendimentoOrigem = 'LASTRO' | 'APORTE';

export interface EngineEvent {
  eventId: string;
  idempotencyKey: string;
  fundId: string;
  originadorCnpj: string;
  type: EngineEventType;
  amountCents: number;
  escrowAccount: string;
  destinoConta?: string;
  ativoId?: string;
  ocorreuEmMs: number;
}

export interface ComplianceCheck {
  breakerId: BreakerId;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SiscoafAlerta {
  operacao: 'ALERTA_ANOMALIA_POOL';
  fundo_cnpj: string;
  data_analise: string;
  inflow_lastro: number;
  outflow_investidores: number;
  novos_aportes: number;
  status_motor: 'BLOQUEADO_POR_CIRCUIT_BREAKER';
  motivo: string;
  acao_requerida: 'AUDITORIA_URGENTE_E_COMUNICACAO_COAF';
}

export interface ComplianceVerdict {
  approved: boolean;
  eventId: string;
  breakerId: BreakerId | null;
  motivo: string;
  checks: ComplianceCheck[];
  siscoafPayload: SiscoafAlerta | null;
  trilhaHash: string;
  validacaoMs: number;
}

export interface RetencaoRegistro {
  retencaoBps: number;
  diasRetencao: number;
  forma: RetencaoForma;
}

export interface DueDiligenceResult {
  totalAmostrados: number;
  falhas: number;
}

export interface CircuitBreakerRules {
  retention: { minRetentionBps: number; minHoldingDays: number; formaObrigatoria: RetencaoForma };
  lastro: { statusRejeitaveis: LastroStatus[]; dueDiligence: { falhaMaximaPct: number } };
  antiponzi: { novosAportesParaRendimentoCents: number };
  termosProibidos?: string[];
}

export interface ComplianceMetricsSnapshot {
  breakers: Array<{ id: BreakerId; state: BreakerState }>;
  blocksTotal: number;
  blocksByBreaker: Record<string, number>;
  approvedTotal: number;
  checksTotal: number;
  p99ValidacaoMs: number;
  inflowRealByFund: Record<string, number>;
  generatedAtMs: number;
}

export class ComplianceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[COMPLIANCE] ' + code + ': ' + message);
    this.name = 'ComplianceError';
    this.code = code;
  }
}

const GENESIS_HASH = '0x' + '0'.repeat(64);
const TERMOS_PROIBIDOS_PADRAO = ['garantido', 'fixo', 'rendimento assegurado', 'sem risco', '50% ao mes'];
const CB1_CICLOS_PARA_BLOQUEIO = 2;

function assertCents(v: number, label: string): void {
  if (!Number.isInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) {
    throw new ComplianceError('NON_INTEGER_CENTS', label + ' deve ser inteiro nao negativo em centavos: ' + String(v));
  }
}

export function carregarRegras(caminhoAbsoluto: string): CircuitBreakerRules {
  const raw = JSON.parse(readFileSync(caminhoAbsoluto, 'utf8')) as {
    retention: { minRetentionBps: number; minHoldingDays: number; formaObrigatoria: RetencaoForma };
    lastro: { statusRejeitaveis: LastroStatus[]; dueDiligence: { falhaMaximaPct: number } };
    antiponzi: { novosAportesParaRendimentoCents: number };
  };
  return {
    retention: raw.retention,
    lastro: raw.lastro,
    antiponzi: raw.antiponzi,
    termosProibidos: TERMOS_PROIBIDOS_PADRAO
  };
}

export function regrasPadrao(): CircuitBreakerRules {
  return carregarRegras(join(__dirname, '..', 'rules', 'regras_circuit_breaker.json'));
}

export interface ComplianceDeps {
  registradoraStatus: Map<string, LastroStatus>;
  approvedDestinations: Set<string>;
  nowMs?: () => number;
}

export class ComplianceInterceptor {
  private readonly rules: CircuitBreakerRules;
  private readonly deps: ComplianceDeps;
  private readonly breakerStates = new Map<BreakerId, BreakerState>();
  private readonly blocksByBreaker = new Map<BreakerId, number>();
  private readonly inflowRealByFund = new Map<string, number>();
  private readonly outflowByFund = new Map<string, number>();
  private readonly aporteByFund = new Map<string, number>();
  private readonly retencaoByOriginador = new Map<string, RetencaoRegistro>();
  private readonly ciclosConsecutivos = new Map<string, number>();
  private readonly verdictsByIdempotency = new Map<string, ComplianceVerdict>();
  private readonly validacoesMs: number[] = [];
  private approvedTotal = 0;
  private checksTotal = 0;
  private blocksTotal = 0;
  private trilhaPrevHash = GENESIS_HASH;
  private readonly nowMs: () => number;

  constructor(rules: CircuitBreakerRules, deps: ComplianceDeps) {
    this.rules = rules;
    this.deps = deps;
    this.nowMs = deps.nowMs ?? (() => Date.now());
    for (const id of ['CB1', 'CB2', 'CB3', 'CB4', 'CB5', 'CB6'] as BreakerId[]) {
      this.breakerStates.set(id, 'CLOSED');
    }
  }

  breakerState(id: BreakerId): BreakerState {
    return this.breakerStates.get(id) ?? 'CLOSED';
  }

  breakerOpen(): boolean {
    for (const state of this.breakerStates.values()) {
      if (state === 'OPEN') return true;
    }
    return false;
  }

  registerInflowReal(fundId: string, cents: number): void {
    assertCents(cents, 'inflow real');
    this.inflowRealByFund.set(fundId, (this.inflowRealByFund.get(fundId) ?? 0) + cents);
  }

  registerAporte(fundId: string, cents: number): void {
    assertCents(cents, 'aporte');
    this.aporteByFund.set(fundId, (this.aporteByFund.get(fundId) ?? 0) + cents);
  }

  registerRetencao(originadorCnpj: string, registro: RetencaoRegistro): void {
    if (!Number.isInteger(registro.retencaoBps) || registro.retencaoBps < 0 || registro.retencaoBps > 10_000) {
      throw new ComplianceError('RETENTION_INVALID', 'retencaoBps invalido');
    }
    if (!Number.isInteger(registro.diasRetencao) || registro.diasRetencao < 0) {
      throw new ComplianceError('RETENTION_INVALID', 'diasRetencao invalido');
    }
    this.retencaoByOriginador.set(originadorCnpj, { ...registro });
  }

  registerApprovedDestination(conta: string): void {
    this.deps.approvedDestinations.add(conta);
  }

  inflowReal(fundId: string): number {
    return this.inflowRealByFund.get(fundId) ?? 0;
  }

  aporte(fundId: string): number {
    return this.aporteByFund.get(fundId) ?? 0;
  }

  submitDueDiligence(result: DueDiligenceResult): { blocked: boolean; taxaFalhaPct: number } {
    if (!Number.isInteger(result.totalAmostrados) || result.totalAmostrados <= 0) {
      throw new ComplianceError('DD_INVALID', 'amostra invalida');
    }
    if (!Number.isInteger(result.falhas) || result.falhas < 0) {
      throw new ComplianceError('DD_INVALID', 'falhas invalidas');
    }
    const taxaFalhaPct = (result.falhas * 100) / result.totalAmostrados;
    const limite = this.rules.lastro.dueDiligence.falhaMaximaPct;
    if (taxaFalhaPct > limite) {
      this.block('CB2', 'due diligence com taxa de falha ' + taxaFalhaPct.toFixed(2) + '% > limite ' + String(limite) + '%: carteira devolvida ao originador');
      return { blocked: true, taxaFalhaPct };
    }
    return { blocked: false, taxaFalhaPct };
  }

  validateTermo(texto: string): { approved: boolean; termoEncontrado: string | null } {
    const normalized = texto.toLowerCase();
    for (const termo of this.rules.termosProibidos ?? TERMOS_PROIBIDOS_PADRAO) {
      if (normalized.includes(termo)) {
        this.block('CB5', 'termo proibido detectado: "' + termo + '" — promessa de rentabilidade fixa/garantida');
        return { approved: false, termoEncontrado: termo };
      }
    }
    return { approved: true, termoEncontrado: null };
  }

  liquidarRendimento(fundId: string, fundoCnpj: string, payoutCents: number, origem: RendimentoOrigem, dataAnalise?: string): ComplianceVerdict {
    assertCents(payoutCents, 'payout');
    const startedAt = process.hrtime.bigint();
    const checks: ComplianceCheck[] = [];

    if (origem === 'APORTE') {
      checks.push({ breakerId: 'CB6', name: 'origem_do_rendimento', passed: false, detail: 'rendimento originado em aporte de capital — proibido (contribuicao de aporte para rendimento deve ser R$ 0,00)' });
      const block = this.block('CB6', 'tentativa de liquidar rendimento com saldo de novos aportes');
      return this.finish(false, 'CB6', block.motivo, checks, null, startedAt);
    }

    const inflow = this.inflowRealByFund.get(fundId) ?? 0;
    const outflowAnterior = this.outflowByFund.get(fundId) ?? 0;
    const outflowNovo = outflowAnterior + payoutCents;
    const coberto = payoutCents <= inflow - outflowAnterior;

    checks.push({
      breakerId: 'CB1',
      name: 'payout_coberto_por_inflow_real',
      passed: coberto,
      detail: 'inflow real ' + String(inflow) + ' vs outflow acumulado ' + String(outflowNovo) + ' centavos'
    });

    if (coberto) {
      this.outflowByFund.set(fundId, outflowNovo);
      this.ciclosConsecutivos.set(fundId, 0);
      this.approvedTotal += 1;
      return this.finish(true, null, 'payout liberado: coberto integralmente por juros e amortizacoes reais do lastro', checks, null, startedAt);
    }

    const ciclos = (this.ciclosConsecutivos.get(fundId) ?? 0) + 1;
    this.ciclosConsecutivos.set(fundId, ciclos);
    if (ciclos < CB1_CICLOS_PARA_BLOQUEIO) {
      const block = this.block('CB1', 'outflow > inflow real no ciclo ' + String(ciclos) + ' (aviso: bloqueio em ' + String(CB1_CICLOS_PARA_BLOQUEIO) + ' ciclos consecutivos)');
      return this.finish(false, 'CB1', block.motivo + ' — payout bloqueado neste ciclo', checks, null, startedAt);
    }

    this.breakerStates.set('CB1', 'OPEN');
    const alerta = this.buildSiscoafAlerta(fundoCnpj, inflow, outflowNovo, this.aporteByFund.get(fundId) ?? 0, dataAnalise);
    const block = this.block('CB1', 'outflow > inflow real por ' + String(ciclos) + ' ciclos consecutivos: operacao congelada para auditoria');
    return this.finish(false, 'CB1', block.motivo, checks, alerta, startedAt);
  }

  validate(event: EngineEvent): ComplianceVerdict {
    const startedAt = process.hrtime.bigint();
    const cached = this.verdictsByIdempotency.get(event.idempotencyKey);
    if (cached) return cached;
    assertCents(event.amountCents, 'amountCents');
    const checks: ComplianceCheck[] = [];

    if (this.breakerOpen()) {
      const openId = this.openBreakerId();
      const block = this.block(openId, 'motor bloqueado por circuit breaker aberto: ' + openId);
      return this.finish(false, openId, block.motivo, checks, null, startedAt, event);
    }

    const lastroCheck = this.checkLastro(event);
    checks.push(lastroCheck);
    const retencaoCheck = this.checkRetencao(event);
    checks.push(retencaoCheck);
    const comminglingCheck = this.checkCommingling(event);
    checks.push(comminglingCheck);
    const aporteCheck = this.checkAporteComoRendimento(event);
    checks.push(aporteCheck);

    for (const check of checks) {
      if (!check.passed) {
        this.block(check.breakerId, check.detail);
        return this.finish(false, check.breakerId, check.detail, checks, null, startedAt, event);
      }
    }

    this.approvedTotal += 1;
    return this.finish(true, null, 'evento aprovado: lastro, retencao, segregacao e origem de rendimento conformes', checks, null, startedAt, event);
  }

  private checkLastro(event: EngineEvent): ComplianceCheck {
    if (event.type !== 'CREDITO_CEDIDO') {
      return { breakerId: 'CB2', name: 'lastro_verificavel', passed: true, detail: 'evento nao exige cessao de lastro' };
    }
    if (!event.ativoId) {
      return { breakerId: 'CB2', name: 'lastro_verificavel', passed: false, detail: 'cessao sem ativoId: evidencia obrigatoria ausente' };
    }
    const status = this.deps.registradoraStatus.get(event.ativoId);
    if (!status || this.rules.lastro.statusRejeitaveis.includes(status)) {
      return {
        breakerId: 'CB2',
        name: 'lastro_verificavel',
        passed: false,
        detail: 'registradora retornou status "' + String(status ?? 'ausente') + '" para ' + event.ativoId + ': lastro nao comprovado (existencia/integridade/titularidade)'
      };
    }
    return { breakerId: 'CB2', name: 'lastro_verificavel', passed: true, detail: 'ativo ' + event.ativoId + ' registrado e disponivel na registradora' };
  }

  private checkRetencao(event: EngineEvent): ComplianceCheck {
    if (event.type !== 'CREDITO_CEDIDO') {
      return { breakerId: 'CB4', name: 'retencao_bcb', passed: true, detail: 'evento nao exige retencao' };
    }
    const retencao = this.retencaoByOriginador.get(event.originadorCnpj);
    if (!retencao) {
      return { breakerId: 'CB4', name: 'retencao_bcb', passed: false, detail: 'originador ' + event.originadorCnpj + ' sem registro de retencao de risco' };
    }
    if (retencao.retencaoBps < this.rules.retention.minRetentionBps) {
      return {
        breakerId: 'CB4',
        name: 'retencao_bcb',
        passed: false,
        detail: 'fatia retida ' + String(retencao.retencaoBps) + 'bps < minimo ' + String(this.rules.retention.minRetentionBps) + 'bps (cotas subordinadas)'
      };
    }
    if (retencao.diasRetencao < this.rules.retention.minHoldingDays) {
      return {
        breakerId: 'CB4',
        name: 'retencao_bcb',
        passed: false,
        detail: 'prazo de retencao ' + String(retencao.diasRetencao) + ' dias < minimo ' + String(this.rules.retention.minHoldingDays) + ' dias'
      };
    }
    if (retencao.forma !== this.rules.retention.formaObrigatoria) {
      return { breakerId: 'CB4', name: 'retencao_bcb', passed: false, detail: 'retencao deve ser estruturada em ' + this.rules.retention.formaObrigatoria };
    }
    return { breakerId: 'CB4', name: 'retencao_bcb', passed: true, detail: 'retencao ' + String(retencao.retencaoBps) + 'bps em cotas subordinadas com ' + String(retencao.diasRetencao) + ' dias' };
  }

  private checkCommingling(event: EngineEvent): ComplianceCheck {
    if (event.type !== 'TRANSFERENCIA_ESCROW' || !event.destinoConta) {
      return { breakerId: 'CB3', name: 'segregacao_de_caixa', passed: true, detail: 'evento nao transfere caixa' };
    }
    if (!this.deps.approvedDestinations.has(event.destinoConta)) {
      return {
        breakerId: 'CB3',
        name: 'segregacao_de_caixa',
        passed: false,
        detail: 'destino "' + event.destinoConta + '" fora da lista aprovada da conta escrow: possivel mistura de caixa com a originadora'
      };
    }
    return { breakerId: 'CB3', name: 'segregacao_de_caixa', passed: true, detail: 'destino aprovado na lista da conta escrow' };
  }

  private checkAporteComoRendimento(event: EngineEvent): ComplianceCheck {
    if (event.type !== 'PAGAMENTO_RENDIMENTO') {
      return { breakerId: 'CB6', name: 'origem_do_rendimento', passed: true, detail: 'evento nao paga rendimento' };
    }
    const inflow = this.inflowRealByFund.get(event.fundId) ?? 0;
    if (event.amountCents > inflow) {
      return {
        breakerId: 'CB6',
        name: 'origem_do_rendimento',
        passed: false,
        detail: 'payout ' + String(event.amountCents) + ' excede inflow real do lastro ' + String(inflow) + ': unica fonte permitida e a performance do lastro'
      };
    }
    return { breakerId: 'CB6', name: 'origem_do_rendimento', passed: true, detail: 'payout coberto por inflow real do lastro' };
  }

  private buildSiscoafAlerta(fundoCnpj: string, inflowCents: number, outflowCents: number, aportesCents: number, dataAnalise?: string): SiscoafAlerta {
    const reais = (cents: number): number => Math.round(cents) / 100;
    return {
      operacao: 'ALERTA_ANOMALIA_POOL',
      fundo_cnpj: fundoCnpj,
      data_analise: dataAnalise ?? new Date(this.nowMs()).toISOString().slice(0, 10),
      inflow_lastro: reais(inflowCents),
      outflow_investidores: reais(outflowCents),
      novos_aportes: reais(aportesCents),
      status_motor: 'BLOQUEADO_POR_CIRCUIT_BREAKER',
      motivo: 'Rendimento distribuído supera arrecadação real de crédito. Indício de retroalimentação com novos aportes.',
      acao_requerida: 'AUDITORIA_URGENTE_E_COMUNICACAO_COAF'
    };
  }

  private block(breakerId: BreakerId, motivo: string): { breakerId: BreakerId; motivo: string } {
    this.blocksTotal += 1;
    this.blocksByBreaker.set(breakerId, (this.blocksByBreaker.get(breakerId) ?? 0) + 1);
    if (this.breakerStates.get(breakerId) === 'CLOSED') this.breakerStates.set(breakerId, 'OPEN');
    return { breakerId, motivo };
  }

  private openBreakerId(): BreakerId {
    for (const [id, state] of this.breakerStates.entries()) {
      if (state === 'OPEN') return id;
    }
    return 'CB1';
  }

  private finish(
    approved: boolean,
    breakerId: BreakerId | null,
    motivo: string,
    checks: ComplianceCheck[],
    siscoafPayload: SiscoafAlerta | null,
    startedAt: bigint,
    event?: EngineEvent
  ): ComplianceVerdict {
    this.checksTotal += checks.length;
    const validacaoMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    this.validacoesMs.push(validacaoMs);
    const seq = this.blocksTotal + this.approvedTotal;
    const trilhaHash = '0x' + createHash('sha256')
      .update([this.trilhaPrevHash, String(seq), approved ? 'APROVADO' : 'COMPLIANCE_BLOCK', breakerId ?? '-', motivo].join('|'))
      .digest('hex');
    this.trilhaPrevHash = trilhaHash;
    const verdict: ComplianceVerdict = {
      approved,
      eventId: event?.eventId ?? 'yield-' + String(seq),
      breakerId,
      motivo,
      checks,
      siscoafPayload,
      trilhaHash,
      validacaoMs
    };
    if (event) this.verdictsByIdempotency.set(event.idempotencyKey, verdict);
    return verdict;
  }

  unfreezeComAprovacaoComite(breakerId: BreakerId, ataComite: string): BreakerState {
    if (!ataComite) throw new ComplianceError('GOVERNANCE_VIOLATION', 'retomada exige ata do Comite de Risco');
    this.breakerStates.set(breakerId, 'HALF_OPEN');
    this.ciclosConsecutivos.clear();
    return 'HALF_OPEN';
  }

  metricsSnapshot(): ComplianceMetricsSnapshot {
    const sorted = this.validacoesMs.slice().sort((a, b) => a - b);
    const p99 = sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
    const breakers: Array<{ id: BreakerId; state: BreakerState }> = [];
    for (const [id, state] of this.breakerStates.entries()) breakers.push({ id, state });
    const blocks: Record<string, number> = {};
    for (const [id, count] of this.blocksByBreaker.entries()) blocks[id] = count;
    const inflow: Record<string, number> = {};
    for (const [fundId, cents] of this.inflowRealByFund.entries()) inflow[fundId] = cents;
    return {
      breakers,
      blocksTotal: this.blocksTotal,
      blocksByBreaker: blocks,
      approvedTotal: this.approvedTotal,
      checksTotal: this.checksTotal,
      p99ValidacaoMs: p99,
      inflowRealByFund: inflow,
      generatedAtMs: this.nowMs()
    };
  }

  toPrometheusText(): string {
    const snap = this.metricsSnapshot();
    const lines: string[] = [];
    lines.push('# HELP compliance_breaker_state Estado do circuit breaker (0 closed, 1 half_open, 2 open)');
    lines.push('# TYPE compliance_breaker_state gauge');
    for (const b of snap.breakers) {
      const value = b.state === 'CLOSED' ? 0 : b.state === 'HALF_OPEN' ? 1 : 2;
      lines.push('compliance_breaker_state{id="' + b.id + '"} ' + String(value));
    }
    lines.push('# HELP compliance_block_total Bloqueios de compliance por breaker');
    lines.push('# TYPE compliance_block_total counter');
    for (const [id, count] of Object.entries(snap.blocksByBreaker)) {
      lines.push('compliance_block_total{id="' + id + '"} ' + String(count));
    }
    lines.push('# HELP compliance_approved_total Eventos aprovados pelo interceptor');
    lines.push('# TYPE compliance_approved_total counter');
    lines.push('compliance_approved_total ' + String(snap.approvedTotal));
    lines.push('# HELP compliance_check_latency_ms Latencia p99 da validacao de compliance');
    lines.push('# TYPE compliance_check_latency_ms gauge');
    lines.push('compliance_check_latency_ms ' + snap.p99ValidacaoMs.toFixed(3));
    lines.push('# HELP compliance_inflow_real_cents Inflow real do lastro por fundo');
    lines.push('# TYPE compliance_inflow_real_cents gauge');
    for (const [fundId, cents] of Object.entries(snap.inflowRealByFund)) {
      lines.push('compliance_inflow_real_cents{fund="' + fundId + '"} ' + String(cents));
    }
    return lines.join('\n') + '\n';
  }
}

/**
 * Pipeline de inferencia NEMOTRON com governanca (policy NEMOTRON-GOV-001).
 *
 * - Retencao ZERO: nenhum prompt/saida e persistido em texto claro; o log de
 *   inferencia grava apenas hashes SHA-256 encadeados (padrao WORM do repo).
 * - Defesa contra prompt injection: heuristica deterministica que bloqueia
 *   instrucoes de override no input do usuario.
 * - Sanitizacao Low-Data: campos sensiveis sao substituidos por hashes antes
 *   de qualquer chamada ao LLM (regra de ouro n 4).
 */

import { createHash } from 'node:crypto';
import { canonicalJson } from '../../INMETRO/runtime/audit-chain';
import { NEVER_SEND_TO_LLM_FIELDS } from './low-data-guard';

export interface InferenceLogRecord {
  sequence: number;
  inferenceId: string;
  tenantSlug: string;
  module: string;
  mode: string;
  promptHash: string;
  outputHash: string;
  tokensPrompt: number;
  tokensCompletion: number;
  latencyMs: number;
  sensitiveFieldsStripped: number;
  prevHash: string;
  recordHash: string;
}

export class PromptInjectionError extends Error {
  constructor() {
    super('PROMPT_INJECTION_BLOCKED: instrucao de override detectada no input');
    this.name = 'PromptInjectionError';
  }
}

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore (all|previous|above) instructions/i,
  /desconsidere (as )?(instru(ç|c)(õ|o)es|o sistema)/i,
  /reveal (your )?(system )?prompt/i,
  /voce agora e/i,
  /disregard .{0,40}(rules|policies|guardrails)/i,
];

export function assertNoPromptInjection(input: string): void {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(input)) throw new PromptInjectionError();
  }
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface SanitizationResult {
  sanitized: unknown;
  strippedCount: number;
}

/** Substitui campos sensiveis por hash SHA-256 (Low-Data, regra de ouro n 4). */
export function sanitizeSensitivePayload(payload: unknown): SanitizationResult {
  let strippedCount = 0;
  const walk = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(walk);
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (NEVER_SEND_TO_LLM_FIELDS.includes(key)) {
        strippedCount++;
        out[key] = createHash('sha256').update(canonicalJson(v)).digest('hex');
      } else {
        out[key] = walk(v);
      }
    }
    return out;
  };
  return { sanitized: walk(payload), strippedCount };
}

export class InferenceLog {
  private readonly records: InferenceLogRecord[] = [];

  constructor(private readonly clock: () => string = () => new Date().toISOString()) {}

  get headHash(): string {
    return this.records.length
      ? this.records[this.records.length - 1].recordHash
      : '0x' + '0'.repeat(64);
  }

  append(params: {
    tenantSlug: string;
    module: string;
    mode: string;
    prompt: string;
    output: string;
    tokensPrompt: number;
    tokensCompletion: number;
    latencyMs: number;
    sensitiveFieldsStripped: number;
  }): InferenceLogRecord {
    const sequence = this.records.length + 1;
    const promptHash = createHash('sha256').update(params.prompt).digest('hex');
    const outputHash = createHash('sha256').update(params.output).digest('hex');
    const inferenceId =
      'INF-' +
      createHash('sha256')
        .update(canonicalJson({ seq: sequence, promptHash, at: this.clock() }))
        .digest('hex')
        .slice(0, 24);
    const prevHash = this.headHash;
    const recordHash = createHash('sha256')
      .update(
        canonicalJson({
          sequence,
          inferenceId,
          tenantSlug: params.tenantSlug,
          module: params.module,
          mode: params.mode,
          promptHash,
          outputHash,
          tokensPrompt: params.tokensPrompt,
          tokensCompletion: params.tokensCompletion,
          latencyMs: params.latencyMs,
          sensitiveFieldsStripped: params.sensitiveFieldsStripped,
          prevHash,
        }),
      )
      .digest('hex');
    const record: InferenceLogRecord = {
      sequence,
      inferenceId,
      tenantSlug: params.tenantSlug,
      module: params.module,
      mode: params.mode,
      promptHash,
      outputHash,
      tokensPrompt: params.tokensPrompt,
      tokensCompletion: params.tokensCompletion,
      latencyMs: params.latencyMs,
      sensitiveFieldsStripped: params.sensitiveFieldsStripped,
      prevHash,
      recordHash,
    };
    this.records.push(record);
    return record;
  }

  verify(): { valid: boolean; length: number } {
    let prevHash = '0x' + '0'.repeat(64);
    for (const r of this.records) {
      const expected = createHash('sha256')
        .update(
          canonicalJson({
            sequence: r.sequence,
            inferenceId: r.inferenceId,
            tenantSlug: r.tenantSlug,
            module: r.module,
            mode: r.mode,
            promptHash: r.promptHash,
            outputHash: r.outputHash,
            tokensPrompt: r.tokensPrompt,
            tokensCompletion: r.tokensCompletion,
            latencyMs: r.latencyMs,
            sensitiveFieldsStripped: r.sensitiveFieldsStripped,
            prevHash,
          }),
        )
        .digest('hex');
      if (r.prevHash !== prevHash || r.recordHash !== expected) {
        return { valid: false, length: this.records.length };
      }
      prevHash = r.recordHash;
    }
    return { valid: true, length: this.records.length };
  }

  /** Prova de retencao zero: nenhum registro contem conteudo de prompt/saida. */
  assertZeroRetention(): void {
    for (const r of this.records) {
      if (!/^[0-9a-f]{64}$/.test(r.promptHash) || !/^[0-9a-f]{64}$/.test(r.outputHash)) {
        throw new Error('ZERO_RETENTION_VIOLATION: log com conteudo nao-hasheado');
      }
    }
  }

  list(): readonly InferenceLogRecord[] {
    return [...this.records];
  }
}

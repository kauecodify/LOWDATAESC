/**
 * Orquestrador de inferencia NEMOTRON.
 *
 * Roteia cada requisicao para o adapter do modo de deploy correto, aplica a
 * governance do manifest (modulos permitidos por tenant, budget de tokens,
 * rate limit horario), audita toda inferencia no log WORM sem retencao de
 * conteudo (policy NEMOTRON-GOV-001) e expoe as ferramentas INMETRO para o
 * tool-caller agentic.
 */

import {
  NemotronAPIAdapter,
  NemotronChatAdapter,
  NemotronLLMCall,
  NemotronMessage,
  NemotronTool,
  NemotronUsageInfo,
} from '../adapters/nemotron-api';
import { NemotronDockerAdapter } from '../adapters/nemotron-docker';
import { NemotronLocalAdapter } from '../adapters/nemotron-local';
import { RegulatoryLLMEngine } from './regulatory-llm';
import { LegalReasoningEngine } from './legal-reasoning';
import { ToolCallerEngine, ToolDefinition } from './tool-caller';
import { MoEProcessorEngine } from './moe-processor';
import {
  assertNoPromptInjection,
  estimateTokens,
  InferenceLog,
  sanitizeSensitivePayload,
} from '../runtime/inference-pipeline';
import {
  loadNemotronManifest,
  NemotronManifest,
  TokenBudgetExhaustedError,
  TokenBudgetLedger,
} from '../runtime/token-budget';

export type DeploymentMode = 'api' | 'docker' | 'local';
export type NemotronModule = 'regulatory-llm' | 'legal-reasoning' | 'tool-caller' | 'moe-processor';

export interface NemotronOrchestratorConfig {
  mode: DeploymentMode;
  apiConfig?: { endpoint: string; apiKey: string; model: string };
  dockerConfig?: { host: string; port: number; model: string };
  localConfig?: {
    engine: 'ollama' | 'vllm' | 'llamacpp';
    host: string;
    port: number;
    model: string;
  };
  manifest?: NemotronManifest;
  initialBudgets?: Record<string, number>;
  adapterOverride?: NemotronChatAdapter;
  clock?: () => string;
}

export interface InferenceRequest {
  tenantSlug: string;
  module: NemotronModule;
  input: unknown;
}

export interface InferenceResponse {
  success: boolean;
  data?: unknown;
  error?: string;
  tokensUsed: number;
  remainingBudget: number;
  mode: DeploymentMode;
  auditRecordId?: string;
}

export class NemotronModuleNotAllowedError extends Error {
  constructor(tenantSlug: string, module: NemotronModule) {
    super('NEMOTRON_MODULE_NOT_ALLOWED: ' + module + ' para o tenant ' + tenantSlug);
    this.name = 'NemotronModuleNotAllowedError';
  }
}

export class NemotronOrchestrator {
  private readonly adapter: NemotronChatAdapter;
  private readonly mode: DeploymentMode;
  private readonly ledger: TokenBudgetLedger;
  private readonly inferenceLog: InferenceLog;
  readonly regulatoryLLM: RegulatoryLLMEngine;
  readonly legalReasoning: LegalReasoningEngine;
  readonly toolCaller: ToolCallerEngine;
  readonly moeProcessor: MoEProcessorEngine;

  constructor(config: NemotronOrchestratorConfig) {
    this.mode = config.mode;
    const manifest = config.manifest ?? loadNemotronManifest();
    this.ledger = new TokenBudgetLedger(manifest, config.initialBudgets);
    this.inferenceLog = new InferenceLog(config.clock);

    if (config.adapterOverride) {
      this.adapter = config.adapterOverride;
    } else {
      switch (config.mode) {
        case 'api': {
          if (!config.apiConfig) throw new Error('NEMOTRON_CONFIG: apiConfig obrigatorio no modo api');
          this.adapter = new NemotronAPIAdapter({
            endpoint: config.apiConfig.endpoint,
            apiKey: config.apiConfig.apiKey,
            model: config.apiConfig.model,
            maxTokens: 4096,
            temperature: 0.1,
            topP: 0.9,
          });
          break;
        }
        case 'docker': {
          if (!config.dockerConfig) throw new Error('NEMOTRON_CONFIG: dockerConfig obrigatorio no modo docker');
          this.adapter = new NemotronDockerAdapter({
            host: config.dockerConfig.host,
            port: config.dockerConfig.port,
            model: config.dockerConfig.model,
            maxTokens: 4096,
            gpuProfile: 'H100',
            tlsEnabled: false,
          });
          break;
        }
        case 'local': {
          if (!config.localConfig) throw new Error('NEMOTRON_CONFIG: localConfig obrigatorio no modo local');
          this.adapter = new NemotronLocalAdapter({
            engine: config.localConfig.engine,
            host: config.localConfig.host,
            port: config.localConfig.port,
            model: config.localConfig.model,
            quantization: 'Q4_K_M',
            maxTokens: 4096,
          });
          break;
        }
      }
    }

    const callLLM: NemotronLLMCall = async (messages: NemotronMessage[], tools?: NemotronTool[]) => {
      const startedAt = Date.now();
      const response = await this.adapter.chatCompletion(messages, tools);
      const latencyMs = Date.now() - startedAt;
      const prompt = messages.map((m) => m.content).join('\n');
      this.inferenceLog.append({
        tenantSlug: 'system',
        module: 'chat',
        mode: this.mode,
        prompt,
        output: response.choices[0]?.message?.content ?? '',
        tokensPrompt: response.usage.prompt_tokens,
        tokensCompletion: response.usage.completion_tokens,
        latencyMs,
        sensitiveFieldsStripped: 0,
      });
      return response.choices[0]?.message?.content ?? '';
    };

    this.regulatoryLLM = new RegulatoryLLMEngine(callLLM);
    this.legalReasoning = new LegalReasoningEngine(callLLM);
    this.toolCaller = new ToolCallerEngine(callLLM);
    this.moeProcessor = new MoEProcessorEngine(callLLM);
  }

  registerTool(tool: ToolDefinition): void {
    this.toolCaller.registerTool(tool);
  }

  getAdapterInfo(): NemotronUsageInfo {
    return this.adapter.getUsageInfo();
  }

  getManifest(): NemotronManifest {
    return this.ledger.manifest;
  }

  remainingBudget(tenantSlug: string): number {
    return this.ledger.remainingBudget(tenantSlug);
  }

  verifyInferenceLog(): { valid: boolean; length: number } {
    return this.inferenceLog.verify();
  }

  assertZeroRetention(): void {
    this.inferenceLog.assertZeroRetention();
  }

  async dispatch(request: InferenceRequest): Promise<InferenceResponse> {
    const manifest = this.getManifest();
    const tenantConfig = this.ledger.tenantConfig(request.tenantSlug);
    if (!tenantConfig.allowedModules.includes(request.module)) {
      return {
        success: false,
        error: 'NEMOTRON_MODULE_NOT_ALLOWED: ' + request.module + ' para ' + request.tenantSlug,
        tokensUsed: 0,
        remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
        mode: this.mode,
      };
    }

    const serializedInput = JSON.stringify(request.input ?? {});
    if (manifest.governance.promptInjectionDefense) {
      try {
        assertNoPromptInjection(serializedInput);
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          tokensUsed: 0,
          remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
          mode: this.mode,
        };
      }
    }

    const sanitized = sanitizeSensitivePayload(request.input);
    const estimated = estimateTokens(JSON.stringify(sanitized.sanitized)) + tenantConfig.maxTokensPerRequest / 10;

    try {
      this.ledger.assertCanSpend(request.tenantSlug, Math.ceil(estimated), new Date().toISOString());
    } catch (err) {
      return {
        success: false,
        error: (err as Error).message,
        tokensUsed: 0,
        remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
        mode: this.mode,
      };
    }

    const usageBefore = this.inferenceLog.list().reduce(
      (acc, r) => acc + r.tokensPrompt + r.tokensCompletion,
      0,
    );

    try {
      let data: unknown;
      switch (request.module) {
        case 'regulatory-llm':
          data = await this.regulatoryLLM.analyzeDocument(sanitized.sanitized as Parameters<RegulatoryLLMEngine['analyzeDocument']>[0]);
          break;
        case 'legal-reasoning':
          data = await this.legalReasoning.classify(sanitized.sanitized as Parameters<LegalReasoningEngine['classify']>[0]);
          break;
        case 'tool-caller': {
          const goal = (sanitized.sanitized as { goal: string }).goal;
          data = await this.toolCaller.executeSession(
            'session-' + request.tenantSlug + '-' + this.inferenceLog.list().length,
            request.tenantSlug,
            goal,
            10,
          );
          break;
        }
        case 'moe-processor':
          data = await this.moeProcessor.analyzeReport(sanitized.sanitized as Parameters<MoEProcessorEngine['analyzeReport']>[0]);
          break;
        default:
          return {
            success: false,
            error: 'Unknown module: ' + String(request.module),
            tokensUsed: 0,
            remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
            mode: this.mode,
          };
      }

      const totalAfter = this.inferenceLog.list().reduce(
        (acc, r) => acc + r.tokensPrompt + r.tokensCompletion,
        0,
      );
      const tokensUsed = totalAfter - usageBefore;
      this.ledger.recordSpend(request.tenantSlug, tokensUsed, new Date().toISOString());
      const last = this.inferenceLog.list()[this.inferenceLog.list().length - 1];
      return {
        success: true,
        data,
        tokensUsed,
        remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
        mode: this.mode,
        auditRecordId: last?.inferenceId,
      };
    } catch (err) {
      return {
        success: false,
        error: (err as Error).message,
        tokensUsed: 0,
        remainingBudget: this.ledger.remainingBudget(request.tenantSlug),
        mode: this.mode,
      };
    }
  }
}

export { TokenBudgetExhaustedError, TokenBudgetLedger };

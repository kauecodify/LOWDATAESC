/**
 * Adapter Local do Nemotron (Open Weights — Ollama / vLLM / llama.cpp).
 *
 * Infraestrutura 100% independente (air-gapped): o tenant mantém os pesos e
 * os dados sob controle total — modo recomendado para sovereign cloud.
 */

import {
  NemotronAPIResponse,
  NemotronChatAdapter,
  NemotronMessage,
  NemotronUsageInfo,
} from './nemotron-api';
import { createHash } from 'node:crypto';

export type LocalEngine = 'ollama' | 'vllm' | 'llamacpp';

export interface NemotronLocalConfig {
  engine: LocalEngine;
  host: string;
  port: number;
  model: string;
  quantization: 'Q4_K_M' | 'Q5_K_M' | 'Q8_0' | 'FP16';
  maxTokens: number;
}

export class NemotronLocalAdapter implements NemotronChatAdapter {
  private readonly config: NemotronLocalConfig;
  private readonly baseUrl: string;

  constructor(config: NemotronLocalConfig) {
    this.config = config;
    this.baseUrl = 'http://' + config.host + ':' + config.port;
  }

  private deterministicId(messages: NemotronMessage[]): string {
    return 'local-' + createHash('sha256').update(JSON.stringify(messages)).digest('hex').slice(0, 16);
  }

  async chatCompletion(messages: NemotronMessage[]): Promise<NemotronAPIResponse> {
    switch (this.config.engine) {
      case 'ollama':
        return this.ollamaChat(messages);
      case 'vllm':
        return this.vllmChat(messages);
      case 'llamacpp':
        return this.llamacppChat(messages);
      default:
        throw new Error('NEMOTRON_LOCAL_ERROR: engine desconhecido: ' + String(this.config.engine));
    }
  }

  private async ollamaChat(messages: NemotronMessage[]): Promise<NemotronAPIResponse> {
    const response = await fetch(this.baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        stream: false,
        options: { num_ctx: this.config.maxTokens, temperature: 0.1 },
      }),
    });
    if (!response.ok) throw new Error('NEMOTRON_OLLAMA_ERROR ' + response.status);
    const data = (await response.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const promptTokens = data.prompt_eval_count ?? 0;
    const completionTokens = data.eval_count ?? 0;
    return {
      id: this.deterministicId(messages),
      model: this.config.model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: data.message?.content ?? '' },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    };
  }

  private async vllmChat(messages: NemotronMessage[]): Promise<NemotronAPIResponse> {
    const response = await fetch(this.baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        max_tokens: this.config.maxTokens,
        temperature: 0.1,
      }),
    });
    if (!response.ok) throw new Error('NEMOTRON_VLLM_ERROR ' + response.status);
    return (await response.json()) as NemotronAPIResponse;
  }

  private async llamacppChat(messages: NemotronMessage[]): Promise<NemotronAPIResponse> {
    const response = await fetch(this.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages,
        n_predict: this.config.maxTokens,
        temperature: 0.1,
      }),
    });
    if (!response.ok) throw new Error('NEMOTRON_LLAMACPP_ERROR ' + response.status);
    const data = (await response.json()) as {
      content?: string;
      choices?: { message?: { content?: string } }[];
      tokens_evaluated?: number;
      tokens_predicted?: number;
    };
    const promptTokens = data.tokens_evaluated ?? 0;
    const completionTokens = data.tokens_predicted ?? 0;
    return {
      id: this.deterministicId(messages),
      model: this.config.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: data.content ?? data.choices?.[0]?.message?.content ?? '',
          },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    };
  }

  getUsageInfo(): NemotronUsageInfo {
    return {
      mode: 'local',
      engine: this.config.engine,
      model: this.config.model,
      quantization: this.config.quantization,
    };
  }
}

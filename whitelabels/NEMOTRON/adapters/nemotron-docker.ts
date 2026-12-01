/**
 * Adapter Docker do Nemotron (NVIDIA NIM + TensorRT-LLM).
 *
 * Produção corporativa on-premise: dados do tenant nunca saem da
 * infraestrutura (sovereign data only para payloads sensíveis).
 */

import {
  NemotronAPIResponse,
  NemotronChatAdapter,
  NemotronMessage,
  NemotronTool,
  NemotronUsageInfo,
} from './nemotron-api';

export interface NemotronDockerConfig {
  host: string;
  port: number;
  model: string;
  maxTokens: number;
  gpuProfile: 'H100' | 'A100' | 'A10';
  tlsEnabled: boolean;
}

interface DockerHealthResponse {
  status: string;
  gpu: string;
  model: string;
}

export class NemotronDockerAdapter implements NemotronChatAdapter {
  private readonly config: NemotronDockerConfig;
  private readonly baseUrl: string;

  constructor(config: NemotronDockerConfig) {
    this.config = config;
    const protocol = config.tlsEnabled ? 'https' : 'http';
    this.baseUrl = protocol + '://' + config.host + ':' + config.port + '/v1';
  }

  async healthCheck(): Promise<DockerHealthResponse> {
    const response = await fetch(this.baseUrl + '/health');
    if (!response.ok) throw new Error('NEMOTRON_DOCKER_UNHEALTHY ' + response.status);
    return (await response.json()) as DockerHealthResponse;
  }

  async chatCompletion(messages: NemotronMessage[], tools?: NemotronTool[]): Promise<NemotronAPIResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      max_tokens: this.config.maxTokens,
      temperature: 0.1,
      top_p: 0.9,
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const response = await fetch(this.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error('NEMOTRON_DOCKER_ERROR ' + response.status + ': ' + errorText);
    }
    return (await response.json()) as NemotronAPIResponse;
  }

  async generateEmbeddings(
    texts: readonly string[],
    model: string = 'nvidia/nv-embedqa-e5-v5',
  ): Promise<{ data: { embedding: number[] }[]; usage: { total_tokens: number } }> {
    const response = await fetch(this.baseUrl + '/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: texts }),
    });
    if (!response.ok) throw new Error('NEMOTRON_EMBEDDINGS_ERROR ' + response.status);
    return (await response.json()) as { data: { embedding: number[] }[]; usage: { total_tokens: number } };
  }

  getDockerRunCommand(): string {
    return (
      'docker run --gpus all -it --rm \\\n' +
      '  -p ' + this.config.port + ':8000 \\\n' +
      '  -e NGC_API_KEY=$NGC_API_KEY \\\n' +
      '  nvcr.io/nvidia/' + this.config.model + ':latest'
    );
  }

  getUsageInfo(): NemotronUsageInfo {
    return {
      mode: 'docker',
      model: this.config.model,
      host: this.config.host + ':' + this.config.port,
      gpu: this.config.gpuProfile,
    };
  }
}

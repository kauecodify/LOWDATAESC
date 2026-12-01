/**
 * Adapter API do Nemotron (NVIDIA NIM / OpenRouter) — compatível OpenAI.
 *
 * Contrato único de chat compartilhado pelos 3 modos de deploy (api, docker,
 * local): NemotronChatAdapter. O orquestrador conversa apenas com o contrato.
 */

export interface NemotronMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: NemotronToolCall[];
}

export interface NemotronToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface NemotronTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface NemotronAPIConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  temperature: number;
  topP: number;
}

export interface NemotronAPIResponse {
  id: string;
  model: string;
  choices: {
    index: number;
    message: NemotronMessage;
    finish_reason: 'stop' | 'length' | 'tool_calls';
  }[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export type NemotronLLMCall = (
  messages: NemotronMessage[],
  tools?: NemotronTool[],
) => Promise<string>;

export interface NemotronUsageInfo {
  mode: 'api' | 'docker' | 'local';
  model: string;
  [key: string]: unknown;
}

export interface NemotronChatAdapter {
  chatCompletion(messages: NemotronMessage[], tools?: NemotronTool[]): Promise<NemotronAPIResponse>;
  getUsageInfo(): NemotronUsageInfo;
}

export class NemotronAPIAdapter implements NemotronChatAdapter {
  private readonly config: NemotronAPIConfig;

  constructor(config: NemotronAPIConfig) {
    this.config = config;
  }

  async chatCompletion(messages: NemotronMessage[], tools?: NemotronTool[]): Promise<NemotronAPIResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
      top_p: this.config.topP,
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const response = await fetch(this.config.endpoint.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + this.config.apiKey,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error('NEMOTRON_API_ERROR ' + response.status + ': ' + errorText);
    }
    return (await response.json()) as NemotronAPIResponse;
  }

  async streamChatCompletion(
    messages: NemotronMessage[],
    tools: NemotronTool[] | undefined,
    onChunk: (chunk: string) => void,
  ): Promise<void> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
      stream: true,
    };
    if (tools && tools.length > 0) body.tools = tools;
    const response = await fetch(this.config.endpoint.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + this.config.apiKey,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      throw new Error('NEMOTRON_API_STREAM_ERROR ' + response.status);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const lines = decoder.decode(value).split('\n').filter((l) => l.startsWith('data: '));
      for (const line of lines) {
        const data = line.slice(6);
        if (data === '[DONE]') return;
        try {
          const parsed = JSON.parse(data) as { choices?: { delta?: { content?: string } }[] };
          const content = parsed.choices?.[0]?.delta?.content;
          if (content) onChunk(content);
        } catch {
          // chunk SSE malformado é descartado (stream tolerante)
        }
      }
    }
  }

  getUsageInfo(): NemotronUsageInfo {
    return {
      mode: 'api',
      model: this.config.model,
      endpoint: this.config.endpoint,
    };
  }
}

/**
 * Engine tool-caller — Agentic AI com tool calling (protocolo OpenAI).
 *
 * O Nemotron planeja e executa chamadas as APIs deterministicas do INMETRO
 * (equivalencia, DPP, EC 132, NF-e Ready, CBAM, greenwashing, ESG). Regras:
 * nunca inventar dados, nunca exceder maxSteps, toda chamada registrada.
 */

import { NemotronLLMCall, NemotronMessage, NemotronTool } from '../adapters/nemotron-api';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface AgenticStep {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  error?: string;
}

export interface AgenticSession {
  sessionId: string;
  tenantId: string;
  goal: string;
  steps: AgenticStep[];
  finalAnswer: string;
  totalTokensUsed: number;
  completed: boolean;
}

export const AGENTIC_SYSTEM_PROMPT = `Você é um agente autônomo do sistema LOWDATAESC.
Sua função é resolver tarefas complexas de comércio exterior chamando as ferramentas disponíveis.

REGRAS:
1. Analise a solicitação do usuário
2. Identifique quais ferramentas são necessárias
3. Chame as ferramentas na ordem correta
4. Use os resultados de uma chamada como input da próxima
5. Quando tiver informação suficiente, forneça a resposta final
6. NUNCA invente dados — use apenas resultados das ferramentas
7. Se uma ferramenta falhar, tente uma alternativa ou peça esclarecimento

Para chamar ferramentas, responda JSON: {"tool_calls":[{"id":"t1","type":"function","function":{"name":"...","arguments":"{...}"}}]}
Para finalizar, responda JSON: {"final_answer":"..."}`;

export class ToolCallerEngine {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly callLLM: NemotronLLMCall;

  constructor(callLLM: NemotronLLMCall) {
    this.callLLM = callLLM;
  }

  registerTool(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  getAvailableTools(): NemotronTool[] {
    return [...this.tools.values()].map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  async executeSession(
    sessionId: string,
    tenantId: string,
    goal: string,
    maxSteps: number = 10,
  ): Promise<AgenticSession> {
    const session: AgenticSession = {
      sessionId,
      tenantId,
      goal,
      steps: [],
      finalAnswer: '',
      totalTokensUsed: 0,
      completed: false,
    };
    const messages: NemotronMessage[] = [
      { role: 'system', content: AGENTIC_SYSTEM_PROMPT },
      { role: 'user', content: goal },
    ];
    const tools = this.getAvailableTools();
    for (let step = 1; step <= maxSteps; step++) {
      const response = await this.callLLM(messages, tools);
      let parsed: {
        tool_calls?: { function?: { name?: string; arguments?: string } }[];
        final_answer?: string;
      };
      try {
        parsed = JSON.parse(response);
      } catch {
        session.finalAnswer = response;
        return session;
      }
      if (parsed.final_answer !== undefined) {
        session.finalAnswer = parsed.final_answer;
        session.completed = true;
        return session;
      }
      if (Array.isArray(parsed.tool_calls)) {
        for (const call of parsed.tool_calls) {
          const toolName = call.function?.name ?? '';
          let toolArgs: Record<string, unknown> = {};
          try {
            toolArgs = JSON.parse(call.function?.arguments || '{}') as Record<string, unknown>;
          } catch {
            toolArgs = {};
          }
          const tool = this.tools.get(toolName);
          if (tool) {
            try {
              const result = await tool.handler(toolArgs);
              session.steps.push({ step, tool: toolName, args: toolArgs, result });
              messages.push({ role: 'tool', content: JSON.stringify(result) });
            } catch (err) {
              session.steps.push({
                step,
                tool: toolName,
                args: toolArgs,
                result: null,
                error: (err as Error).message,
              });
              messages.push({ role: 'tool', content: JSON.stringify({ error: (err as Error).message }) });
            }
          } else {
            session.steps.push({ step, tool: toolName, args: toolArgs, result: null, error: 'TOOL_NOT_FOUND' });
            messages.push({ role: 'tool', content: JSON.stringify({ error: 'TOOL_NOT_FOUND' }) });
          }
        }
      } else {
        session.finalAnswer = response;
        return session;
      }
    }
    session.finalAnswer = 'Sessão encerrada sem resposta final — máximo de passos atingido.';
    return session;
  }
}

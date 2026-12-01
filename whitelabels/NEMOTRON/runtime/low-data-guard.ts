/**
 * Guarda Low-Data compartilhada NEMOTRON × INMETRO.
 *
 * Campos que JAMAIS podem ser enviados em texto claro a qualquer LLM
 * (política whitelabels/INMETRO/policies/data-minimization.policy.json).
 * O bridge sanitiza automaticamente antes de montar prompts.
 */

export const NEVER_SEND_TO_LLM_FIELDS: readonly string[] = [
  'formula_quimica',
  'custos_unitarios',
  'custo_unitario_brl',
  'fornecedores_primarios',
  'preco_custo_brl_cents',
  'processo_produtivo_detalhado',
  'clientes_finais',
  'sensitivePayload',
];

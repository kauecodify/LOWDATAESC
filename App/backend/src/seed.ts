import type { Deputado } from './domain/types';

export const PRESIDENT_ACTOR_ID = 'presidente-001';
export const COMITE_ACTOR_ID = 'comite-001';

export const SEED_DEPUTADOS: Deputado[] = [
  { id: '11111111-1111-4111-8111-111111111101', nome: 'ANA CARDOSO', partido: 'PSB', uf: 'PE', saldoCents: 1_250_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111102', nome: 'BRUNO LOPES', partido: 'PT', uf: 'SP', saldoCents: 980_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111103', nome: 'CARLA MENEZES', partido: 'MDB', uf: 'MG', saldoCents: 1_120_000_00, auditStatus: 'pending', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111104', nome: 'DIEGO ALVES', partido: 'UNIAO', uf: 'RJ', saldoCents: 760_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111105', nome: 'ELIANA ROCHA', partido: 'PL', uf: 'RS', saldoCents: 1_430_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111106', nome: 'FELIPE SOUZA', partido: 'PSD', uf: 'BA', saldoCents: 690_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111107', nome: 'GABRIELA LIMA', partido: 'REPUBLICANOS', uf: 'PR', saldoCents: 870_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111108', nome: 'HEITOR DIAS', partido: 'PP', uf: 'SC', saldoCents: 540_000_00, auditStatus: 'fail', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111109', nome: 'ISADORA PAZ', partido: 'PDT', uf: 'CE', saldoCents: 1_010_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111110', nome: 'JOAO PEDRO', partido: 'PSDB', uf: 'GO', saldoCents: 930_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111111', nome: 'KLEBER ANTUNES', partido: 'MDB', uf: 'PA', saldoCents: 480_000_00, auditStatus: 'ok', ultimoRepasse: null },
  { id: '11111111-1111-4111-8111-111111111112', nome: 'LUCIANA BRAGA', partido: 'PV', uf: 'AM', saldoCents: 720_000_00, auditStatus: 'ok', ultimoRepasse: null }
];

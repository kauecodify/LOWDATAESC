/**
 * Conectores de ingestao regulatoria (Modulo 1 - Inteligencia & Early Warning).
 *
 * Fontes monitoradas: Comite TBT da OMC (distribuicoes G/TBT/N/xxx), resolucoes
 * SGT-3 (Mercosul) e diretivas europeias (CBAM, EUDR, ESPR/DPP).
 *
 * Status SANDBOX / SIMULATION READY: gerador sintetico deterministico (LCG, sem
 * Math.random) que replica a estrutura dos documentos oficiais. Trafego real
 * exige homologacao bilateral / credenciamento (webhook + API key por fonte).
 */

export type RegulatorySource = 'OMC_TBT' | 'MERCOSUL_SGT3' | 'EU_CBAM' | 'EU_EUDR' | 'EU_ESPR';

export type RequirementTag =
  | 'ROTULAGEM_AMBIENTAL'
  | 'PEGADA_CARBONO'
  | 'DURABILIDADE'
  | 'REPARABILIDADE'
  | 'CONTEUDO_RECICLADO'
  | 'RASTREABILIDADE_ORIGEM'
  | 'EMBARGO_FLORESTAL';

export interface RegulatoryNotification {
  notificationId: string;
  source: RegulatorySource;
  officialRef: string;
  title: string;
  hsHeadings: readonly string[];
  requirementTags: readonly RequirementTag[];
  dateIssued: string;
  consultationDeadline: string;
  membersAffected: readonly string[];
  summary: string;
}

export interface ConnectorStatus {
  source: RegulatorySource;
  mode: 'SANDBOX_SYNTHETIC' | 'HOMOLOGATED';
  lastSyncAt: string;
  notificationsIngested: number;
}

const SOURCE_REFS: Readonly<Record<RegulatorySource, string>> = {
  OMC_TBT: 'G/TBT/N/',
  MERCOSUL_SGT3: 'RES-GMC/',
  EU_CBAM: 'REG-EU-2023-956-ANNEX',
  EU_EUDR: 'REG-EU-2023-1115-ART',
  EU_ESPR: 'REG-EU-2024-1781-WA',
};

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length) % items.length];
}

function dateOffset(baseIso: string, days: number): string {
  return new Date(new Date(baseIso).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export class RegulatoryIngestConnector {
  private readonly statuses = new Map<RegulatorySource, ConnectorStatus>();

  constructor(private readonly clock: () => string = () => new Date().toISOString()) {
    for (const source of Object.keys(SOURCE_REFS) as RegulatorySource[]) {
      this.statuses.set(source, {
        source,
        mode: 'SANDBOX_SYNTHETIC',
        lastSyncAt: this.clock(),
        notificationsIngested: 0,
      });
    }
  }

  getStatuses(): readonly ConnectorStatus[] {
    return [...this.statuses.values()];
  }

  promoteToHomologated(source: RegulatorySource): void {
    const status = this.statuses.get(source);
    if (!status) throw new Error('CONNECTOR_ERROR: fonte desconhecida: ' + source);
    status.mode = 'HOMOLOGATED';
  }

  /**
   * Ingestao deterministica: mesma seed -> mesmo lote de notificacoes
   * (reprodutivel para auditoria e testes). Sandbox apenas.
   */
  ingestBatch(source: RegulatorySource, seed: number, count: number): readonly RegulatoryNotification[] {
    const status = this.statuses.get(source);
    if (!status) throw new Error('CONNECTOR_ERROR: fonte desconhecida: ' + source);
    const rand = lcg(seed);
    const now = this.clock();
    const batch: RegulatoryNotification[] = [];
    for (let i = 0; i < count; i++) {
      const serial = 1000 + Math.floor(rand() * 9000);
      const chapter = 25 + Math.floor(rand() * 40);
      const hs = 'HS' + String(chapter * 100 + Math.floor(rand() * 100)).padStart(4, '0');
      const tagPool: readonly RequirementTag[] =
        source === 'EU_EUDR'
          ? ['RASTREABILIDADE_ORIGEM', 'EMBARGO_FLORESTAL']
          : source === 'EU_CBAM'
            ? ['PEGADA_CARBONO']
            : source === 'EU_ESPR'
              ? ['DURABILIDADE', 'REPARABILIDADE', 'CONTEUDO_RECICLADO']
              : ['ROTULAGEM_AMBIENTAL', 'PEGADA_CARBONO', 'CONTEUDO_RECICLADO'];
      const tags: RequirementTag[] = [pick(rand, tagPool)];
      if (rand() > 0.6) tags.push(pick(rand, tagPool));
      const notification: RegulatoryNotification = {
        notificationId: source + '-' + seed + '-' + i,
        source,
        officialRef: SOURCE_REFS[source] + serial,
        title:
          source === 'OMC_TBT'
            ? 'Notificação de medida técnica - rotulagem e requisitos ambientais (' + hs + ')'
            : source === 'MERCOSUL_SGT3'
              ? 'Resolução SGT-3 - harmonização de requisitos técnicos (' + hs + ')'
              : 'Atto delegado UE - ' + source + ' (' + hs + ')',
        hsHeadings: [hs],
        requirementTags: [...new Set(tags)],
        dateIssued: now.slice(0, 10),
        consultationDeadline: dateOffset(now, source === 'OMC_TBT' ? 60 : 30 + Math.floor(rand() * 30)),
        membersAffected: source === 'OMC_TBT' ? [pick(rand, ['UE', 'EUA', 'CHN', 'JPN'])] : [],
        summary:
          'Proposta de exigência técnica/ambiental notificada sob ' +
          source +
          ' com prazo de comentários encerrando em ' +
          dateOffset(now, source === 'OMC_TBT' ? 60 : 45) +
          '.',
      };
      batch.push(notification);
    }
    status.lastSyncAt = now;
    status.notificationsIngested += batch.length;
    return batch;
  }
}

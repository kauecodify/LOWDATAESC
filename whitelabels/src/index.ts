/**
 * Camada whitelabel BRLIA: 30 parceiros (4 grupos) + Growth Engine.
 *
 * - Porta hexagonal unica: core/adapter-interface.ts
 * - Registro declarativo: config/partners.manifest.json
 * - Adaptadores concretos por grupo: adapters/{originators,fintechs,supply-chain,baas-infra}
 * - Growth Engine: atribuicao, revshare/rebate, webhooks, /whitelabel/:partnerSlug/simulate
 *
 * STATUS: todos os conectores externos em SANDBOX / SIMULATION READY ate a
 * homologacao bilateral com cada instituicao (status homologated no manifest).
 */

import { PartnerRegistry } from './core/partner-registry';
import { GrowthEngine } from './core/growth-engine';
import { PartnerConfig, PartnerGroup, PartnerStatus } from './core/adapter-interface';
import { BasePartnerAdapter } from './adapters/base-partner-adapter';

export * from './core/adapter-interface';
export * from './core/partner-registry';
export * from './core/growth-engine';
export { BasePartnerAdapter } from './adapters/base-partner-adapter';
export { ByxAdapter, createByxAdapter } from './adapters/originators/byx';
export { FazcredAdapter, createFazcredAdapter } from './adapters/originators/fazcred';
export { FinantoAdapter, createFinantoAdapter } from './adapters/originators/finanto';
export { AvellozFinanceAdapter, createAvellozFinanceAdapter } from './adapters/originators/avelloz-finance';
export { MultiplikeAdapter, createMultiplikeAdapter } from './adapters/originators/multiplike';
export { OuroPretoInvestimentosAdapter, createOuroPretoInvestimentosAdapter } from './adapters/originators/ouro-preto-investimentos';
export { ArticoCapitalAdapter, createArticoCapitalAdapter } from './adapters/originators/artico-capital';
export { SunoAdapter, createSunoAdapter } from './adapters/originators/suno';
export { RaizesMicrofinancasAdapter, createRaizesMicrofinancasAdapter } from './adapters/originators/raizes-microfinancas';
export { VivoAdapter, createVivoAdapter } from './adapters/originators/vivo';
export { WellhubAdapter, createWellhubAdapter } from './adapters/originators/wellhub';
export { AsaasAdapter, createAsaasAdapter } from './adapters/fintechs/asaas';
export { NeonAdapter, createNeonAdapter } from './adapters/fintechs/neon';
export { PagseguroAdapter, createPagseguroAdapter } from './adapters/fintechs/pagseguro';
export { ZePagouAdapter, createZePagouAdapter } from './adapters/fintechs/ze-pagou';
export { CumbucaAdapter, createCumbucaAdapter } from './adapters/fintechs/cumbuca';
export { PipeimobAdapter, createPipeimobAdapter } from './adapters/fintechs/pipeimob';
export { SkyAdapter, createSkyAdapter } from './adapters/fintechs/sky';
export { NubankAdapter, createNubankAdapter } from './adapters/fintechs/nubank';
export { CreditasAdapter, createCreditasAdapter } from './adapters/fintechs/creditas';
export { SolfacilAdapter, createSolfacilAdapter } from './adapters/fintechs/solfacil';
export { AntecipaCercAdapter, createAntecipaCercAdapter } from './adapters/supply-chain/antecipa-cerc';
export { TotvsAdapter, createTotvsAdapter } from './adapters/supply-chain/totvs';
export { OpencoAdapter, createOpencoAdapter } from './adapters/supply-chain/openco';
export { AgrolendAdapter, createAgrolendAdapter } from './adapters/supply-chain/agrolend';
export { QiTechAdapter, createQiTechAdapter } from './adapters/baas-infra/qi-tech';
export { CelcoinAdapter, createCelcoinAdapter } from './adapters/baas-infra/celcoin';
export { DockAdapter, createDockAdapter } from './adapters/baas-infra/dock';
export { FitbankAdapter, createFitbankAdapter } from './adapters/baas-infra/fitbank';
export { MateraAdapter, createMateraAdapter } from './adapters/baas-infra/matera';

export interface WhitelabelRuntime {
  registry: PartnerRegistry;
  growth: GrowthEngine;
}

export function createWhitelabelRuntime(manifestPath?: string, webhookSecret?: string): WhitelabelRuntime {
  const registry = new PartnerRegistry(manifestPath);
  const growth = new GrowthEngine(registry, undefined, webhookSecret);
  return { registry, growth };
}

export type { PartnerConfig, PartnerGroup, PartnerStatus };

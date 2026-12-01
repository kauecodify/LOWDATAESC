-- =============================================================================
-- LOWDATAESC / INMETRO — Schema relacional (PostgreSQL / Supabase)
-- Isolamento por tenant_id com Row-Level Security (RLS) estrito.
-- Auditoria append-only (WORM): trigger BEFORE DELETE/UPDATE bloqueado.
-- Dinheiro em BIGINT (centavos); taxas em INTEGER (bps); hashes em CHAR(64).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Domínio multi-tenant
-- ---------------------------------------------------------------------------
CREATE TYPE tenant_status AS ENUM ('sandbox', 'homologated', 'reserved');
CREATE TYPE tenant_role AS ENUM (
  'ADMIN_TENANT', 'REGULADOR_INMETRO_IPEM', 'ANALISTA_DEFESA_COMERCIAL',
  'EXPORTADOR_CORPORATIVO', 'AUDITOR_OAC', 'INVESTIDOR_READONLY'
);
CREATE TYPE platform_module AS ENUM (
  'INTELIGENCIA_REGULATORIA', 'DEFESA_COMERCIAL_TBT', 'DPP_EQUIVALENCIA',
  'COMPLIANCE_TRIBUTARIO_EC132', 'VIGILANCIA_GREENWASHING', 'GOVERNANCA_ESG_B3'
);

CREATE TABLE tenants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  status          tenant_status NOT NULL DEFAULT 'sandbox',
  actor_profile   TEXT NOT NULL,
  theme           JSONB NOT NULL,               -- paleta, tipografia, sealNaming
  feature_flags   JSONB NOT NULL DEFAULT '{}'::jsonb,
  modules         platform_module[] NOT NULL,
  config_hash     CHAR(64) NOT NULL,            -- SHA-256 do manifest (registry)
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tenant_domains (
  domain     TEXT PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX idx_domains_tenant ON tenant_domains(tenant_id);

CREATE TABLE users (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subject    TEXT NOT NULL,
  role       tenant_role NOT NULL,
  UNIQUE (tenant_id, subject)
);

-- ---------------------------------------------------------------------------
-- Módulo 1 — Inteligência Regulatória & Early Warning
-- ---------------------------------------------------------------------------
CREATE TABLE ncm_registrations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ncm_code          TEXT NOT NULL,
  hs_heading        TEXT NOT NULL,
  product_description TEXT NOT NULL,
  supply_chain      TEXT NOT NULL,
  export_volume_brl_cents BIGINT NOT NULL CHECK (export_volume_brl_cents >= 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ncm_code)
);

CREATE TABLE tbt_notifications (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source                TEXT NOT NULL,           -- OMC_TBT | MERCOSUL_SGT3 | EU_CBAM | EU_EUDR | EU_ESPR
  notification_id       TEXT NOT NULL UNIQUE,
  official_ref          TEXT NOT NULL,
  title                 TEXT NOT NULL,
  hs_headings           TEXT[] NOT NULL,
  requirement_tags      TEXT[] NOT NULL,
  date_issued           DATE NOT NULL,
  consultation_deadline DATE NOT NULL,
  summary               TEXT NOT NULL,
  ingest_seed           BIGINT,                  -- reprodutibilidade LCG do conector
  ingest_hash           CHAR(64) NOT NULL        -- hash canônico do lote (auditoria)
);

CREATE TABLE regulatory_alerts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ncm_registration  UUID NOT NULL REFERENCES ncm_registrations(id) ON DELETE CASCADE,
  notification_id   TEXT NOT NULL REFERENCES tbt_notifications(notification_id),
  severity          TEXT NOT NULL CHECK (severity IN ('CRITICO','ALTO','MEDIO')),
  days_to_deadline  INT NOT NULL,
  matched_tags      TEXT[] NOT NULL,
  message           TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Módulo 2 — Denúncias & Triagem Jurídica TBT
-- ---------------------------------------------------------------------------
CREATE TYPE tbt_class AS ENUM (
  'REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL',
  'ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA',
  'BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE'
);

CREATE TABLE complaints (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reporter_company  TEXT NOT NULL,
  measure_id        TEXT NOT NULL,
  importing_member  TEXT NOT NULL,
  ncm_codes         TEXT[] NOT NULL,
  consultation_deadline DATE NOT NULL,
  status            TEXT NOT NULL DEFAULT 'RECEBIDA',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE legal_triages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id    UUID NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  classification  tbt_class NOT NULL,
  score           SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  factors         JSONB NOT NULL,
  legal_basis     TEXT[] NOT NULL,
  recommended_action TEXT NOT NULL,
  triage_hash     CHAR(64) NOT NULL
);

CREATE TABLE dossiers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  complaint_id  UUID NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  dossier_id    TEXT NOT NULL UNIQUE,
  markdown      TEXT NOT NULL,
  dossier_hash  CHAR(64) NOT NULL,
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Módulo 3 — Passaporte Digital de Produto (DPP) & Equivalência
-- ---------------------------------------------------------------------------
CREATE TABLE digital_passports (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  passport_id     TEXT NOT NULL UNIQUE,
  issuer_oac_id   TEXT NOT NULL,
  product_sku     TEXT NOT NULL,
  product_name    TEXT NOT NULL,
  ncm_code        TEXT NOT NULL,
  lot_id          TEXT NOT NULL,
  traceability_source TEXT NOT NULL,
  origin_trace_ref    TEXT,
  circularity     JSONB NOT NULL,
  attestations    JSONB NOT NULL,
  merkle_root     CHAR(64) NOT NULL,
  evidence_leaf_count SMALLINT NOT NULL,
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until     DATE NOT NULL,
  signature       CHAR(64) NOT NULL,            -- HMAC-SHA-256 (chave por tenant)
  UNIQUE (tenant_id, lot_id, product_sku)
);

CREATE TABLE dpp_evidence (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  passport_id   TEXT NOT NULL REFERENCES digital_passports(passport_id) ON DELETE CASCADE,
  evidence_id   TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL,
  metric        TEXT NOT NULL,
  declared_value TEXT,                          -- hash se sensitive = true
  unit          TEXT NOT NULL,
  source_norm   TEXT NOT NULL,
  sensitive     BOOLEAN NOT NULL DEFAULT false,
  leaf_hash     CHAR(64) NOT NULL
);

CREATE TABLE equivalence_assessments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  from_norm_id      TEXT NOT NULL,
  to_norm_id        TEXT NOT NULL,
  verdict           TEXT NOT NULL CHECK (verdict IN ('EQUIVALENTE','PARCIAL','NAO_EQUIVALENTE')),
  matched_criteria  TEXT[] NOT NULL,
  missing_criteria  TEXT[] NOT NULL,
  evidence_required TEXT[] NOT NULL,
  assessed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, from_norm_id, to_norm_id)
);

-- ---------------------------------------------------------------------------
-- Módulo 4 — Compliance Tributário (EC 132/2023)
-- ---------------------------------------------------------------------------
CREATE TABLE tax_simulations (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ncm_code                  TEXT NOT NULL,
  horizon_years             INT[] NOT NULL,
  net_transition_cost_brl_cents BIGINT NOT NULL,
  non_compliance_cost_brl_cents BIGINT NOT NULL,
  market_access_gain_brl_cents  BIGINT NOT NULL,
  seal_savings_brl_cents        BIGINT NOT NULL,
  ebitda_margin_impact_bps  INT NOT NULL,
  verdict                   TEXT NOT NULL,
  evidence_hash             CHAR(64) NOT NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE seal_validations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nfe_access_key    TEXT NOT NULL,
  seal_id           TEXT NOT NULL,
  scheme            TEXT NOT NULL,
  eligible          BOOLEAN NOT NULL,
  reduction_bps     INT NOT NULL DEFAULT 0,
  reason            TEXT NOT NULL,
  evidence_hash     CHAR(64) NOT NULL,          -- evidência NF-e Ready (RFB/OMC)
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (nfe_access_key, seal_id)
);

-- ---------------------------------------------------------------------------
-- Módulo 5 — Vigilância Anti-Greenwashing
-- ---------------------------------------------------------------------------
CREATE TABLE greenwashing_findings (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  claim_id            TEXT NOT NULL,
  company_id          TEXT NOT NULL,
  claim_type          TEXT NOT NULL,
  risk_score          SMALLINT NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
  priority            TEXT NOT NULL CHECK (priority IN ('IMEDIATA','PRIORITARIA','ROTINA')),
  inconsistencies     TEXT[] NOT NULL,
  feedback_loop_action TEXT NOT NULL,
  inspection_order_hash CHAR(64) NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Módulo 6 — ESG / B3
-- ---------------------------------------------------------------------------
CREATE TABLE esg_datasets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  dataset_id      TEXT NOT NULL UNIQUE,
  company_name    TEXT NOT NULL,
  period          TEXT NOT NULL,
  metrics         JSONB NOT NULL,
  merkle_roots    TEXT[] NOT NULL,
  dataset_hash    CHAR(64) NOT NULL,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Auditoria append-only (por tenant) — sem UPDATE/DELETE
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  sequence    BIGINT NOT NULL,
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  timestamp   TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor       TEXT NOT NULL,
  event       TEXT NOT NULL,
  payload     JSONB NOT NULL,
  prev_hash   CHAR(64) NOT NULL,
  record_hash CHAR(64) NOT NULL,
  PRIMARY KEY (tenant_id, sequence)
);
CREATE INDEX idx_audit_tenant_time ON audit_log(tenant_id, timestamp DESC);

CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_APPEND_ONLY: % em audit_log nao permitido (tenant %, seq %)',
    TG_OP, OLD.tenant_id, OLD.sequence;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- ---------------------------------------------------------------------------
-- Row-Level Security estrito por tenant_id
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::UUID;
$$ LANGUAGE sql STABLE;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ncm_registrations','regulatory_alerts','complaints','dossiers',
    'digital_passports','equivalence_assessments','tax_simulations',
    'seal_validations','greenwashing_findings','esg_datasets','audit_log','users'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%s ON %I USING (tenant_id = current_tenant_id())',
      t, t);
  END LOOP;
END $$;

CREATE POLICY tenant_isolation_tenants ON tenants
  USING (id = current_tenant_id());

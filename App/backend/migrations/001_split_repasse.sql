-- LOWDATAESC Split Repasse v2 - schema inicial
CREATE TABLE IF NOT EXISTS deputados (
  id                          UUID PRIMARY KEY,
  nome                        TEXT NOT NULL,
  partido                     TEXT NOT NULL,
  uf                          TEXT NOT NULL CHECK (char_length(uf) = 2),
  saldo_cents                 BIGINT NOT NULL DEFAULT 0 CHECK (saldo_cents >= 0),
  audit_status                TEXT NOT NULL DEFAULT 'ok' CHECK (audit_status IN ('ok','pending','fail')),
  ultimo_repasse_valor_cents  BIGINT,
  ultimo_repasse_at           TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS split_config (
  id            UUID PRIMARY KEY,
  version       TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','PUBLISHED','REJECTED')),
  created_by    TEXT NOT NULL,
  approved_by   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ,
  previous_hash TEXT,
  hash          TEXT NOT NULL,
  signature     TEXT,
  submitted_at  TIMESTAMPTZ,
  self_edited_bp BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS deputado_split (
  config_id     UUID NOT NULL REFERENCES split_config(id) ON DELETE CASCADE,
  deputado_id   UUID NOT NULL,
  percentual_bp INT  NOT NULL CHECK (percentual_bp BETWEEN 0 AND 10000),
  PRIMARY KEY (config_id, deputado_id)
);

CREATE TABLE IF NOT EXISTS carteira_split (
  config_id      UUID NOT NULL REFERENCES split_config(id) ON DELETE CASCADE,
  deputado_id    UUID NOT NULL,
  carteira_tipo  TEXT NOT NULL CHECK (carteira_tipo IN ('LIQUIDA','RETENCAO','ESCROW','FUNDO_PARTIDARIO','TAXA','CUSTOM')),
  carteira_id    TEXT,
  percentual_bp  INT  NOT NULL CHECK (percentual_bp BETWEEN 0 AND 10000),
  min_bp         INT  NOT NULL DEFAULT 0,
  PRIMARY KEY (config_id, deputado_id, carteira_tipo)
);

CREATE TABLE IF NOT EXISTS split_audit (
  id         BIGSERIAL PRIMARY KEY,
  config_id  UUID REFERENCES split_config(id),
  actor_id   TEXT NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('CREATE_DRAFT','EDIT','SUBMIT','APPROVE','PUBLISH','REJECT','DENY')),
  field      TEXT,
  from_value TEXT,
  to_value   TEXT,
  momento    TIMESTAMPTZ NOT NULL DEFAULT now(),
  hash       TEXT NOT NULL,
  prev_hash  TEXT
);

CREATE TABLE IF NOT EXISTS ledger_event (
  id            BIGSERIAL PRIMARY KEY,
  tx_id         UUID NOT NULL,
  deputado_id   UUID NOT NULL,
  deputado_nome TEXT,
  bruto_cents   BIGINT NOT NULL,
  liquido_cents BIGINT NOT NULL,
  retencao_cents BIGINT NOT NULL DEFAULT 0,
  escrow_cents   BIGINT NOT NULL DEFAULT 0,
  tax_cents      BIGINT NOT NULL DEFAULT 0,
  hash          TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending','ok','fail')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_deputado ON ledger_event(deputado_id, id);
CREATE INDEX IF NOT EXISTS idx_audit_config ON split_audit(config_id, id);
CREATE INDEX IF NOT EXISTS idx_ledger_tx ON ledger_event(tx_id);

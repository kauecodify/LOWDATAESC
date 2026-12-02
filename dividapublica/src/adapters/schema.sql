-- LOWDATAESC - esquema de persistencia duravel (dividapublica)
-- Idempotencia distribuida, journal de saga, outbox transacional e ledger escrow.

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key          TEXT PRIMARY KEY,
  result_hash  CHAR(64)   NOT NULL,
  result       JSONB      NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL,
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS saga_state (
  tx_id    TEXT PRIMARY KEY,
  status   TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMMITTED', 'COMPENSATED', 'INTERRUPTED')),
  ctx      JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saga_entries (
  seq     BIGSERIAL PRIMARY KEY,
  tx_id   TEXT NOT NULL REFERENCES saga_state (tx_id),
  step    TEXT NOT NULL,
  phase   TEXT NOT NULL CHECK (phase IN ('DO', 'OK', 'UNDO', 'FAIL', 'COMPENSATED')),
  at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saga_entries_tx ON saga_entries (tx_id, seq);

CREATE TABLE IF NOT EXISTS outbox_events (
  id                TEXT PRIMARY KEY,
  event_id          TEXT NOT NULL UNIQUE,
  tenant            TEXT NOT NULL,
  tx_id             TEXT NOT NULL,
  event_type        TEXT NOT NULL,
  payload_canonical JSONB NOT NULL,
  status            TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED')),
  attempts          INTEGER NOT NULL DEFAULT 0,
  next_attempt_at   TIMESTAMPTZ NOT NULL,
  last_error        TEXT,
  created_at        TIMESTAMPTZ NOT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS escrow_balances (
  account    TEXT PRIMARY KEY,
  tenant     TEXT NOT NULL DEFAULT '',
  balance    BIGINT NOT NULL CHECK (balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bond_stock (
  isin        TEXT PRIMARY KEY,
  stock_micro BIGINT NOT NULL CHECK (stock_micro >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS escrow_entries (
  seq        BIGSERIAL PRIMARY KEY,
  tx_id      TEXT NOT NULL,
  tenant     TEXT NOT NULL,
  account    TEXT NOT NULL,
  isin       TEXT NOT NULL,
  debit      BIGINT NOT NULL CHECK (debit >= 0),
  credit     BIGINT NOT NULL CHECK (credit >= 0),
  memo       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_escrow_account ON escrow_entries (account, seq);

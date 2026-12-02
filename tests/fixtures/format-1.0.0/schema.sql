-- 来源：tag v1.0.0 的 app/db.py（冻结，不许改）
CREATE TABLE IF NOT EXISTS cards (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    bank         TEXT NOT NULL DEFAULT '',
    color        TEXT NOT NULL DEFAULT '#4F6EF7',
    card_image   TEXT NOT NULL DEFAULT '',
    bill_day     INTEGER NOT NULL DEFAULT 0,
    repay_day    INTEGER NOT NULL DEFAULT 5,
    lead_days    INTEGER NOT NULL DEFAULT 0,
    limit_amount REAL NOT NULL DEFAULT 0,
    notes        TEXT NOT NULL DEFAULT '',
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bills (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id    INTEGER NOT NULL,
    period     TEXT NOT NULL,
    amount     REAL NOT NULL DEFAULT 0,
    due_date   TEXT NOT NULL,
    paid       INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(card_id, period),
    FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS fees (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id      INTEGER NOT NULL UNIQUE,
    amount       REAL NOT NULL DEFAULT 0,
    next_date    TEXT NOT NULL DEFAULT '',
    rule_note    TEXT NOT NULL DEFAULT '',
    target_count INTEGER NOT NULL DEFAULT 0,
    done_count   INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL,
    FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS benefits (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id    INTEGER NOT NULL,
    name       TEXT NOT NULL,
    total      INTEGER NOT NULL DEFAULT 0,
    used       INTEGER NOT NULL DEFAULT 0,
    expire_type TEXT NOT NULL DEFAULT 'date',
    expire_date TEXT NOT NULL DEFAULT '',
    cycle      TEXT NOT NULL DEFAULT 'yearly',
    next_reset TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bills_card ON bills(card_id, period);
CREATE INDEX IF NOT EXISTS idx_benefits_card ON benefits(card_id);

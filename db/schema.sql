-- APL 2026 PostgreSQL Database Schema

-- Users table (real credits only: starts at 0.00 until deposit approved)
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(100) PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(100) NOT NULL,
  balance NUMERIC(12,2) DEFAULT 0.00,
  winnings_balance NUMERIC(12,2) DEFAULT 0.00,
  role VARCHAR(20) DEFAULT 'player',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS winnings_balance NUMERIC(12,2);

-- OTP Codes table
CREATE TABLE IF NOT EXISTS otp_codes (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  otp VARCHAR(10) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Teams table
CREATE TABLE IF NOT EXISTS teams (
  id VARCHAR(100) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  short_name VARCHAR(20) NOT NULL,
  tagline VARCHAR(255),
  primary_color VARCHAR(50),
  secondary_color VARCHAR(50),
  badge_bg VARCHAR(100),
  captain VARCHAR(100),
  female_count INT DEFAULT 2
);

-- Players table
CREATE TABLE IF NOT EXISTS players (
  id VARCHAR(100) PRIMARY KEY,
  team_id VARCHAR(100) REFERENCES teams(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  jersey_size VARCHAR(20),
  jersey_number VARCHAR(20),
  role VARCHAR(100),
  is_female BOOLEAN DEFAULT FALSE,
  is_captain BOOLEAN DEFAULT FALSE
);

-- Matches table
CREATE TABLE IF NOT EXISTS matches (
  id VARCHAR(50) PRIMARY KEY,
  match_number INT NOT NULL,
  stage VARCHAR(50) NOT NULL,
  title VARCHAR(100),
  time VARCHAR(100) NOT NULL,
  team1_id VARCHAR(100),
  team2_id VARCHAR(100),
  overs INT DEFAULT 6,
  status VARCHAR(50) DEFAULT 'upcoming',
  betting_open BOOLEAN DEFAULT TRUE,
  winner_id VARCHAR(100),
  is_tie BOOLEAN DEFAULT FALSE,
  team1_score VARCHAR(50),
  team2_score VARCHAR(50),
  notes TEXT
);

-- Tournament State
CREATE TABLE IF NOT EXISTS tournament_state (
  id VARCHAR(50) PRIMARY KEY,
  current_stage VARCHAR(50) DEFAULT 'league',
  global_betting_open BOOLEAN DEFAULT TRUE,
  team_betting_open BOOLEAN DEFAULT TRUE,
  champion_id VARCHAR(100),
  top4_teams JSONB DEFAULT '[]',
  finalists JSONB DEFAULT '[]',
  odds_config JSONB DEFAULT '{"mode":"dynamic","settlementMode":"odds","minOdds":1.15,"maxOdds":5.0,"zeroBetOdds":1.8,"stageZeroBetOdds":1.9,"houseMarginPct":5,"liquidityAnchor":500,"withdrawFeePct":10,"teamBidLimit":10000,"matchBidLimit":10000,"allowPayLater":true,"maxCreditPerPlayer":10000,"stageOdds":{},"matchOdds":{},"stageBidLimits":{},"matchBidLimits":{}}'::jsonb
);

ALTER TABLE tournament_state
  ADD COLUMN IF NOT EXISTS team_betting_open BOOLEAN DEFAULT TRUE;

ALTER TABLE tournament_state
  ADD COLUMN IF NOT EXISTS odds_config JSONB DEFAULT '{"mode":"dynamic","settlementMode":"odds","minOdds":1.15,"maxOdds":5.0,"zeroBetOdds":1.8,"stageZeroBetOdds":1.9,"houseMarginPct":5,"liquidityAnchor":500,"withdrawFeePct":10,"teamBidLimit":10000,"matchBidLimit":10000,"allowPayLater":true,"maxCreditPerPlayer":10000,"stageOdds":{},"matchOdds":{},"stageBidLimits":{},"matchBidLimits":{}}'::jsonb;

UPDATE tournament_state
  SET odds_config = jsonb_set(
    jsonb_set(odds_config, '{zeroBetOdds}', '1.8'::jsonb, true),
    '{settlementMode}', '"odds"'::jsonb, true
  ) || '{"defaultOddsMigratedTo195":true,"defaultOddsMigratedTo180":true}'::jsonb
  WHERE id = 'apl_2026'
    AND odds_config IS NOT NULL
    AND COALESCE((odds_config->>'defaultOddsMigratedTo180')::boolean, false) = false
    AND COALESCE(odds_config->>'zeroBetOdds', '2.5') IN ('2.5', '1.95');

UPDATE tournament_state
  SET odds_config = odds_config || '{"defaultOddsMigratedTo195":true,"defaultOddsMigratedTo180":true}'::jsonb
  WHERE id = 'apl_2026'
    AND odds_config IS NOT NULL
    AND COALESCE((odds_config->>'defaultOddsMigratedTo180')::boolean, false) = false;

UPDATE tournament_state
  SET odds_config = jsonb_set(
    odds_config,
    '{stageZeroBetOdds}',
    '1.9'::jsonb,
    true
  ) || '{"stageDefaultOddsMigratedTo250":true,"stageDefaultOddsMigratedTo190":true}'::jsonb
  WHERE id = 'apl_2026'
    AND odds_config IS NOT NULL
    AND COALESCE((odds_config->>'stageDefaultOddsMigratedTo190')::boolean, false) = false
    AND COALESCE(odds_config->>'stageZeroBetOdds', '2.5') IN ('2.5', '1.95');

UPDATE tournament_state
  SET odds_config = odds_config || '{"stageDefaultOddsMigratedTo250":true,"stageDefaultOddsMigratedTo190":true}'::jsonb
  WHERE id = 'apl_2026'
    AND odds_config IS NOT NULL
    AND COALESCE((odds_config->>'stageDefaultOddsMigratedTo190')::boolean, false) = false;

-- Team Standings / Stats
CREATE TABLE IF NOT EXISTS team_stats (
  team_id VARCHAR(100) PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  played INT DEFAULT 0,
  won INT DEFAULT 0,
  lost INT DEFAULT 0,
  tied INT DEFAULT 0,
  points INT DEFAULT 0,
  nrr NUMERIC(8,3) DEFAULT 0.000
);

-- Bets table
CREATE TABLE IF NOT EXISTS bets (
  id VARCHAR(100) PRIMARY KEY,
  user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE,
  user_name VARCHAR(100),
  type VARCHAR(20) NOT NULL, -- 'stage' or 'match'
  target_id VARCHAR(100) NOT NULL, -- match id or stage name
  team_id VARCHAR(100) NOT NULL,
  stage VARCHAR(50) NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  paid_amount NUMERIC(12,2) DEFAULT 0.00, -- amount covered by verified wallet balance
  paid_from_winnings NUMERIC(12,2) DEFAULT 0.00, -- wallet stake portion deducted from winning returns
  odds NUMERIC(8,2) NOT NULL,
  status VARCHAR(20) DEFAULT 'active', -- 'active', 'won', 'lost', 'refunded', 'revoked', 'disqualified'
  payout NUMERIC(12,2) DEFAULT 0.00,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE bets
  ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(12,2);

ALTER TABLE bets
  ADD COLUMN IF NOT EXISTS paid_from_winnings NUMERIC(12,2) DEFAULT 0.00;

UPDATE bets
  SET paid_amount = amount
  WHERE paid_amount IS NULL;

ALTER TABLE bets
  ALTER COLUMN paid_amount SET DEFAULT 0.00;

UPDATE users u
  SET winnings_balance = LEAST(
    GREATEST(0.00, COALESCE(u.balance, 0.00)),
    COALESCE((SELECT SUM(b.payout) FROM bets b WHERE b.user_id = u.id AND b.status = 'won'), 0.00)
  )
  WHERE u.winnings_balance IS NULL;

ALTER TABLE users
  ALTER COLUMN winnings_balance SET DEFAULT 0.00;

CREATE INDEX IF NOT EXISTS idx_bets_user_id ON bets(user_id);
CREATE INDEX IF NOT EXISTS idx_bets_target_id ON bets(target_id);
CREATE INDEX IF NOT EXISTS idx_otp_email ON otp_codes(email);

-- Deposits table (player pays via UPI QR/ID, admin verifies UTR & credits wallet)
CREATE TABLE IF NOT EXISTS deposits (
  id VARCHAR(100) PRIMARY KEY,
  user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE,
  player_name VARCHAR(100) NOT NULL,
  player_email VARCHAR(255) NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  utr VARCHAR(100) NOT NULL,
  payment_method VARCHAR(30) DEFAULT 'UPI',
  player_note TEXT,
  admin_note TEXT,
  status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  processed_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_deposits_user_id ON deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_deposits_status ON deposits(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deposits_utr_active
  ON deposits (LOWER(utr))
  WHERE status IN ('pending', 'approved');

-- Withdrawals table (platform fee applied on withdrawal, 0% on betting)
CREATE TABLE IF NOT EXISTS withdrawals (
  id VARCHAR(100) PRIMARY KEY,
  user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE,
  player_name VARCHAR(100) NOT NULL,
  player_email VARCHAR(255) NOT NULL,
  gross_amount NUMERIC(12,2) NOT NULL,
  feeable_amount NUMERIC(12,2) DEFAULT 0.00,
  fee_pct NUMERIC(5,2) NOT NULL DEFAULT 10.00,
  fee_amount NUMERIC(12,2) NOT NULL,
  net_amount NUMERIC(12,2) NOT NULL,
  payout_method VARCHAR(30) DEFAULT 'UPI',
  payout_details TEXT,
  payout_note TEXT,
  admin_note TEXT,
  status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'paid', 'rejected'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  processed_at TIMESTAMP
);

ALTER TABLE withdrawals
  ADD COLUMN IF NOT EXISTS feeable_amount NUMERIC(12,2) DEFAULT 0.00;
ALTER TABLE withdrawals
  ADD COLUMN IF NOT EXISTS payout_method VARCHAR(30) DEFAULT 'UPI';
ALTER TABLE withdrawals
  ADD COLUMN IF NOT EXISTS payout_details TEXT;

CREATE INDEX IF NOT EXISTS idx_withdrawals_user_id ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);

-- User Login / Logout Audit Logs (stored in DB for auditing; not rendered on UI)
CREATE TABLE IF NOT EXISTS user_activity_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(100) REFERENCES users(id) ON DELETE SET NULL,
  email VARCHAR(255) NOT NULL,
  player_name VARCHAR(255),
  event_type VARCHAR(20) NOT NULL CHECK (event_type IN ('login', 'logout')),
  auth_method VARCHAR(50) DEFAULT 'email_otp',
  ip_address VARCHAR(100),
  user_agent TEXT,
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_activity_logs_user_id ON user_activity_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_email ON user_activity_logs(email);
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_event_type ON user_activity_logs(event_type);
CREATE INDEX IF NOT EXISTS idx_user_activity_logs_created_at ON user_activity_logs(created_at DESC);

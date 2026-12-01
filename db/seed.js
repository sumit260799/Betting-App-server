import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool, query } from '../config/db.js';
import { TEAMS, INITIAL_SCHEDULE } from '../data/tournamentData.js';
import { DEFAULT_ODDS_CONFIG } from '../utils/oddsCalculator.js';
import { finalizeTournamentChampion } from '../utils/betPaymentLedger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function initAndSeedDb() {
  console.log('🔄 Initializing PostgreSQL database tables...');
  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
  await query(schemaSql);
  console.log('✅ Tables initialized successfully.');

  // Check if teams already exist
  const existingTeams = await query('SELECT COUNT(*) FROM teams');
  if (parseInt(existingTeams.rows[0].count, 10) === 0) {
    console.log('🌱 Seeding teams and players...');
    for (const team of TEAMS) {
      await query(
        `INSERT INTO teams (id, name, short_name, tagline, primary_color, secondary_color, badge_bg, captain, female_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          team.id,
          team.name,
          team.shortName,
          team.tagline,
          team.primaryColor,
          team.secondaryColor,
          team.badgeBg,
          team.captain,
          team.players.filter(p => p.isFemale).length
        ]
      );

      // Seed Team Stats
      await query(
        `INSERT INTO team_stats (team_id, played, won, lost, tied, points, nrr)
         VALUES ($1, 0, 0, 0, 0, 0, 0.000)`,
        [team.id]
      );

      // Seed Players
      for (const p of team.players) {
        await query(
          `INSERT INTO players (id, team_id, name, jersey_size, jersey_number, role, is_female, is_captain)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            p.id,
            team.id,
            p.name,
            p.jerseySize,
            p.jerseyNumber,
            p.role,
            !!p.isFemale,
            !!p.isCaptain
          ]
        );
      }
    }
    console.log('✅ Teams and players seeded.');
  }

  // Check if matches exist
  const existingMatches = await query('SELECT COUNT(*) FROM matches');
  if (parseInt(existingMatches.rows[0].count, 10) === 0) {
    console.log('🌱 Seeding match fixtures...');
    for (const m of INITIAL_SCHEDULE) {
      await query(
        `INSERT INTO matches (id, match_number, stage, title, time, team1_id, team2_id, overs, status, betting_open)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          m.id,
          m.matchNumber,
          m.stage,
          m.title || `Match ${m.matchNumber}`,
          m.time,
          m.team1Id,
          m.team2Id,
          m.overs,
          m.status,
          m.bettingOpen
        ]
      );
    }
    console.log('✅ Match fixtures seeded.');
  }

  // Check tournament state
  const stateRes = await query('SELECT * FROM tournament_state WHERE id = $1', ['apl_2026']);
  if (stateRes.rows.length === 0) {
    await query(
      `INSERT INTO tournament_state (id, current_stage, global_betting_open, team_betting_open, top4_teams, finalists, odds_config)
       VALUES ($1, 'league', true, true, $2, $3, $4)`,
      ['apl_2026', JSON.stringify(TEAMS.map(t => t.id)), JSON.stringify([]), JSON.stringify(DEFAULT_ODDS_CONFIG)]
    );
    console.log('✅ Tournament state initialized.');
  } else if (!stateRes.rows[0].odds_config) {
    await query(
      `UPDATE tournament_state SET odds_config = $1 WHERE id = 'apl_2026'`,
      [JSON.stringify(DEFAULT_ODDS_CONFIG)]
    );
  }

  // Self-heal if Grand Final already finished with a winner while tournament_state was left in 'final'
  const unfinalizedRes = await query(
    `SELECT m.winner_id
     FROM matches m
     CROSS JOIN tournament_state ts
     WHERE ts.id = 'apl_2026'
       AND (m.id = 'final' OR m.stage = 'final')
       AND m.status = 'completed'
       AND COALESCE(m.is_tie, false) = false
       AND m.winner_id IS NOT NULL
       AND (ts.current_stage <> 'completed' OR ts.champion_id IS NULL)
     LIMIT 1`
  );
  if (unfinalizedRes.rows.length > 0) {
    const championId = unfinalizedRes.rows[0].winner_id;
    const healClient = await pool.connect();
    try {
      await healClient.query('BEGIN');
      await finalizeTournamentChampion(healClient, championId);
      await healClient.query('COMMIT');
      console.log(`🏆 Auto-finalized tournament champion (${championId}) from completed Grand Final.`);
    } catch (healErr) {
      await healClient.query('ROLLBACK');
      console.error('Failed to auto-finalize champion on startup:', healErr);
    } finally {
      healClient.release();
    }
  }

  // Optional demo seeding only when SEED_DEMO_DATA=true (disabled by default for real-money play)
  const userCount = await query('SELECT COUNT(*) FROM users');
  if (process.env.SEED_DEMO_DATA === 'true' && parseInt(userCount.rows[0].count, 10) === 0) {
    console.log('🌱 Seeding default demo bettors...');
    const demoUsers = [
      { id: 'u_tanmoy', email: 'tanmoy@acceleron.com', name: 'Tanmoy (Strikers)', balance: 1000 },
      { id: 'u_subhadip', email: 'subhadip@acceleron.com', name: 'Subhadip (Mavericks)', balance: 1000 },
      { id: 'u_prosenjit', email: 'prosenjit@acceleron.com', name: 'Prosenjit (Knight Riders)', balance: 1000 },
      { id: 'u_sourav', email: 'sourav@acceleron.com', name: 'Sourav D (Super XI)', balance: 1000 },
      { id: 'u_santanu', email: 'santanu@acceleron.com', name: 'Santanu (Predator)', balance: 1000 },
      { id: 'u_manisha', email: 'manisha@acceleron.com', name: 'Manisha (Mavericks)', balance: 1000 },
      { id: 'u_srija', email: 'srija@acceleron.com', name: 'Srija (Strikers)', balance: 1000 },
    ];
    for (const u of demoUsers) {
      await query(
        `INSERT INTO users (id, email, name, balance, role) VALUES ($1, $2, $3, $4, 'player')`,
        [u.id, u.email, u.name, u.balance]
      );
    }

    // Seed initial bets
    await query(
      `INSERT INTO bets (id, user_id, user_name, type, target_id, team_id, stage, amount, odds, status, payout)
       VALUES 
       ('bet_seed_1', 'u_subhadip', 'Subhadip', 'stage', 'league', 'acceleron-mavericks', 'league', 250, 3.5, 'active', 0),
       ('bet_seed_2', 'u_prosenjit', 'Prosenjit', 'stage', 'league', 'acceleron-knight-riders', 'league', 300, 3.0, 'active', 0),
       ('bet_seed_3', 'u_sourav', 'Sourav D', 'match', 'm1', 'acceleron-super-xi', 'league', 150, 2.2, 'active', 0),
       ('bet_seed_4', 'u_manisha', 'Manisha', 'match', 'm1', 'acceleron-strikers', 'league', 200, 1.9, 'active', 0)`
    );
    console.log('✅ Demo bettors and seed bets created.');
  }

  console.log('🎉 Database is completely initialized and ready!');
}

// Allow direct execution
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  initAndSeedDb()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Database seed error:', err);
      process.exit(1);
    });
}

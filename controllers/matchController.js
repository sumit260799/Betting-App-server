import { query } from '../config/db.js';
import { normalizeOddsConfig } from '../utils/oddsCalculator.js';

export const getMatches = async (req, res) => {
  try {
    const matchesRes = await query('SELECT * FROM matches ORDER BY match_number ASC');
    const stateRes = await query('SELECT * FROM tournament_state WHERE id = $1', ['apl_2026']);
    const state = stateRes.rows[0] || { current_stage: 'league', global_betting_open: true };

    const matches = matchesRes.rows.map(m => ({
      id: m.id,
      matchNumber: m.match_number,
      stage: m.stage,
      title: m.title,
      time: m.time,
      team1Id: m.team1_id,
      team2Id: m.team2_id,
      overs: m.overs,
      status: m.status,
      bettingOpen: m.betting_open && state.global_betting_open,
      result: m.status === 'completed' ? {
        winnerId: m.winner_id,
        isTie: m.is_tie,
        team1Score: m.team1_score,
        team2Score: m.team2_score,
        notes: m.notes
      } : null
    }));

    return res.json({
      success: true,
      matches,
      tournamentState: {
        currentStage: state.current_stage,
        globalBettingOpen: state.global_betting_open,
        teamBettingOpen: state.team_betting_open ?? true,
        championId: state.champion_id,
        top4Teams: state.top4_teams || [],
        finalists: state.finalists || [],
        oddsConfig: normalizeOddsConfig(state.odds_config),
      }
    });
  } catch (err) {
    console.error('getMatches error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch matches.' });
  }
};

import { query } from '../config/db.js';

export const getTeams = async (req, res) => {
  try {
    const teamsRes = await query('SELECT * FROM teams ORDER BY name ASC');
    const playersRes = await query('SELECT * FROM players ORDER BY is_captain DESC, is_female DESC, name ASC');
    const statsRes = await query('SELECT * FROM team_stats');

    const teams = teamsRes.rows.map(team => {
      const teamPlayers = playersRes.rows.filter(p => p.team_id === team.id).map(p => ({
        id: p.id,
        name: p.name,
        jerseySize: p.jersey_size,
        jerseyNumber: p.jersey_number,
        role: p.role,
        isFemale: p.is_female,
        isCaptain: p.is_captain
      }));

      const stat = statsRes.rows.find(s => s.team_id === team.id) || {
        played: 0, won: 0, lost: 0, tied: 0, points: 0, nrr: 0
      };

      return {
        id: team.id,
        name: team.name,
        shortName: team.short_name,
        tagline: team.tagline,
        primaryColor: team.primary_color,
        secondaryColor: team.secondary_color,
        badgeBg: team.badge_bg,
        captain: team.captain,
        players: teamPlayers,
        stats: {
          played: stat.played,
          won: stat.won,
          lost: stat.lost,
          tied: stat.tied,
          points: stat.points,
          nrr: parseFloat(stat.nrr)
        }
      };
    });

    return res.json({ success: true, teams });
  } catch (err) {
    console.error('getTeams error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch teams.' });
  }
};

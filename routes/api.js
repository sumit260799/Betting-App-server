import express from 'express';
import { sendOtp, verifyOtp, logoutUser, getMe, addFunds } from '../controllers/authController.js';
import { placeBet, getUserBets, getAllBets } from '../controllers/betController.js';
import { createDeposit, getMyDeposits } from '../controllers/depositController.js';
import { createWithdrawal, getMyWithdrawals } from '../controllers/withdrawalController.js';
import { getTeams } from '../controllers/teamController.js';
import { getMatches } from '../controllers/matchController.js';
import { 
  verifyAdmin, 
  verifyAdminAccess,
  getAdminBets,
  getAdminDeposits,
  processAdminDeposit,
  getAdminWithdrawals,
  processAdminWithdrawal,
  getOddsConfig,
  updateOddsConfig,
  updateBidLimits,
  revokeUnpaidBetsHandler,
  toggleGlobalBetting, 
  toggleTeamBetting,
  toggleMatchBetting, 
  recordMatchResult, 
  setSemiFinalMatches,
  advanceToSemiFinals, 
  advanceToFinal, 
  crownChampion, 
  resetTournament 
} from '../controllers/adminController.js';
import { authenticateToken } from '../middleware/auth.js';

const router = express.Router();

// --- Auth Routes ---
router.post('/auth/send-otp', sendOtp);
router.post('/auth/verify-otp', verifyOtp);
router.post('/auth/logout', logoutUser);
router.get('/auth/me', authenticateToken, getMe);
router.post('/auth/add-funds', authenticateToken, addFunds);

// --- Tournament Data Routes ---
router.get('/teams', getTeams);
router.get('/matches', getMatches);

// --- Betting Routes ---
router.get('/bets/all', getAllBets);
router.get('/bets/my', authenticateToken, getUserBets);
router.post('/bets', authenticateToken, placeBet);

// --- Deposit Routes (UPI QR + UTR verification, 0% fee) ---
router.get('/deposits/my', authenticateToken, getMyDeposits);
router.post('/deposits', authenticateToken, createDeposit);

// --- Withdrawal Routes (Platform fee applies on withdraw) ---
router.get('/withdrawals/my', authenticateToken, getMyWithdrawals);
router.post('/withdrawals', authenticateToken, createWithdrawal);

// --- Admin Routes ---
router.post('/admin/verify', verifyAdmin, verifyAdminAccess);
router.get('/admin/bets', verifyAdmin, getAdminBets);
router.get('/admin/deposits', verifyAdmin, getAdminDeposits);
router.post('/admin/deposits/process', verifyAdmin, processAdminDeposit);
router.get('/admin/withdrawals', verifyAdmin, getAdminWithdrawals);
router.post('/admin/withdrawals/process', verifyAdmin, processAdminWithdrawal);
router.get('/admin/odds-config', verifyAdmin, getOddsConfig);
router.post('/admin/odds-config', verifyAdmin, updateOddsConfig);
router.post('/admin/bid-limits', verifyAdmin, updateBidLimits);
router.post('/admin/revoke-unpaid', verifyAdmin, revokeUnpaidBetsHandler);
router.post('/admin/emergency-lock', verifyAdmin, toggleGlobalBetting);
router.post('/admin/team-betting-lock', verifyAdmin, toggleTeamBetting);
router.post('/admin/match-lock', verifyAdmin, toggleMatchBetting);
router.post('/admin/match-result', verifyAdmin, recordMatchResult);
router.post('/admin/set-sf-matches', verifyAdmin, setSemiFinalMatches);
router.post('/admin/advance-sf', verifyAdmin, advanceToSemiFinals);
router.post('/admin/advance-final', verifyAdmin, advanceToFinal);
router.post('/admin/crown-champion', verifyAdmin, crownChampion);
router.post('/admin/reset', verifyAdmin, resetTournament);

export default router;

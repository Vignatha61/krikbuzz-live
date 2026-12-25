export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified?: boolean;
  authProvider?: 'local' | 'google' | 'both';
  createdAt: string;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export interface BallDTO {
  id: string;
  matchId: string;
  seq: number;
  cycleNumber: number;
  innings: number;
  over: number;
  overNumber: number;
  ballInOver: number;
  displayOver: string;
  legalBallNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  batterId: string;
  batterName: string;
  nonStrikerName: string;
  bowlerId: string;
  bowlerName: string;
  runsBat: number;
  runsExtra: number;
  runsTotal: number;
  extraType: string | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  isBoundary: boolean;
  chip: string;
  scoreAfter: number;
  wicketsAfter: number;
  oversAfter: string;
  commentary: string;
  aiCommentary: string | null;
  createdAt: string;
}

export interface BattingRowDTO {
  playerId: string;
  playerName: string;
  team: string;
  battingPosition: number;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  strikeRate: string;
  isOut: boolean;
  dismissalText: string | null;
  isAtCrease: boolean;
  isOnStrike: boolean;
}

export interface BowlingRowDTO {
  playerId: string;
  playerName: string;
  team: string;
  overs: string;
  ballsBowled: number;
  maidens: number;
  runsConceded: number;
  wicketsTaken: number;
  economy: string;
  wides: number;
  noBalls: number;
  isCurrentBowler: boolean;
}

export interface InningsSummaryDTO {
  id: string;
  cycleNumber: number;
  innings: number;
  battingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: string;
  highlights: string[];
  summaryText: string;
  source: string;
  createdAt: string;
}

export type MatchStatus = 'upcoming' | 'live' | 'innings_break' | 'completed';

export interface SquadPlayerDTO {
  id: string;
  name: string;
  team: string;
  teamShort: string;
  role: string;
  country?: string | null;
  playerImg?: string | null;
  battingStyle?: string | null;
  bowlingStyle?: string | null;
}

export interface MatchSummaryDTO {
  id: string;
  seriesName: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  venue: string;
  oversPerInnings: number;
  status: MatchStatus;
  matchType?: string | null;
  gender?: string | null;
  category?: string | null;
  teamAImg?: string | null;
  teamBImg?: string | null;
  scheduledAt?: string | null;
  matchStarted?: boolean;
  matchEnded?: boolean;
  provider?: string | null;
  lastSyncedAt?: string | null;
  cycleNumber: number;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  firstInningsRuns: number | null;
  firstInningsWickets: number | null;
  firstInningsOvers: string | null;
  resultText: string | null;
  currentSeq: number;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: string;
  requiredRunRate: string | null;
  currentOverNumber: number;
  nextPredictableOver: number;
  striker: BattingRowDTO | null;
  nonStriker: BattingRowDTO | null;
  currentBowler: BowlingRowDTO | null;
  recentChips: string[];
  updatedAt: string;
}

export interface MatchDetailDTO extends MatchSummaryDTO {
  battingCard: BattingRowDTO[];
  bowlingCard: BowlingRowDTO[];
  inningsSummaries: InningsSummaryDTO[];
  recentBalls: BallDTO[];
  squad?: SquadPlayerDTO[];
}

export interface CricketSyncStatusDTO {
  provider: 'cricapi';
  configured: boolean;
  dailyLimit: number;
  callsToday: number;
  remainingToday: number;
  lastSyncedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  counts: {
    totalMatches: number;
    liveMatches: number;
    upcomingMatches: number;
    completedMatches: number;
    players: number;
  };
}

export interface PredictionDTO {
  id: string;
  matchId: string;
  userId: string;
  cycleNumber: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: 'pending' | 'scored';
  actualRuns: number | null;
  points: number | null;
  createdAt: string;
}

export interface LeaderboardEntryDTO {
  rank: number;
  userId: string;
  userName: string;
  totalPoints: number;
  predictionsCount: number;
  exactHits: number;
  adjacentHits: number;
  updatedAt: string;
}

export interface ChatMessageDTO {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export type WsServerMessage =
  | {
      type: 'connected';
      matchId: string;
      latestSeq: number;
      replayedCount: number;
    }
  | {
      type: 'ball';
      seq: number;
      replayed?: boolean;
      ball: BallDTO;
      match?: MatchSummaryDTO;
    }
  | {
      type: 'ball_commentary';
      seq: number;
      matchId: string;
      aiCommentary: string;
    }
  | {
      type: 'match_update';
      match: MatchDetailDTO;
    }
  | {
      type: 'chat';
      message: ChatMessageDTO;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      entries: LeaderboardEntryDTO[];
    }
  | {
      type: 'innings_summary';
      matchId: string;
      summary: InningsSummaryDTO;
    }
  | {
      type: 'pong';
      ts: number;
    };

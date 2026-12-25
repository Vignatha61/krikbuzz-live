export interface PlayerSeed {
  id: string;
  name: string;
  team: string;
  teamShort: string;
  role: 'batter' | 'wk' | 'allrounder' | 'bowler';
  battingOrder: number;
}

export interface MatchPreset {
  id: string;
  seriesName: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  venue: string;
  oversPerInnings: number;
}

export const DEMO_MATCH_ID = 'demo';

export const MATCH_PRESETS: MatchPreset[] = [
  {
    id: DEMO_MATCH_ID,
    seriesName: "ICC Men's T20 World Cup - Super 8",
    teamA: 'India',
    teamB: 'Australia',
    teamAShort: 'IND',
    teamBShort: 'AUS',
    venue: 'Wankhede Stadium, Mumbai',
    oversPerInnings: 20,
  },
  {
    id: 't20-ind-eng',
    seriesName: "ICC Men's T20 World Cup - Semi Final",
    teamA: 'India',
    teamB: 'England',
    teamAShort: 'IND',
    teamBShort: 'ENG',
    venue: 'Providence Stadium, Guyana',
    oversPerInnings: 20,
  },
  {
    id: 'ipl-mi-rcb',
    seriesName: 'Indian Premier League 2026',
    teamA: 'Mumbai Indians',
    teamB: 'Royal Challengers Bengaluru',
    teamAShort: 'MI',
    teamBShort: 'RCB',
    venue: 'Wankhede Stadium, Mumbai',
    oversPerInnings: 20,
  },
];

export const SEED_PLAYERS: PlayerSeed[] = [
  // India (IND) - using legacy mm-* IDs to preserve all foreign-key references
  { id: 'mm-1', name: 'Rohit Sharma', team: 'India', teamShort: 'IND', role: 'batter', battingOrder: 1 },
  { id: 'mm-2', name: 'Virat Kohli', team: 'India', teamShort: 'IND', role: 'batter', battingOrder: 2 },
  { id: 'mm-3', name: 'Rishabh Pant', team: 'India', teamShort: 'IND', role: 'wk', battingOrder: 3 },
  { id: 'mm-4', name: 'Suryakumar Yadav', team: 'India', teamShort: 'IND', role: 'batter', battingOrder: 4 },
  { id: 'mm-5', name: 'Hardik Pandya', team: 'India', teamShort: 'IND', role: 'allrounder', battingOrder: 5 },
  { id: 'mm-6', name: 'Shivam Dube', team: 'India', teamShort: 'IND', role: 'allrounder', battingOrder: 6 },
  { id: 'mm-7', name: 'Ravindra Jadeja', team: 'India', teamShort: 'IND', role: 'allrounder', battingOrder: 7 },
  { id: 'mm-8', name: 'Axar Patel', team: 'India', teamShort: 'IND', role: 'allrounder', battingOrder: 8 },
  { id: 'mm-9', name: 'Kuldeep Yadav', team: 'India', teamShort: 'IND', role: 'bowler', battingOrder: 9 },
  { id: 'mm-10', name: 'Jasprit Bumrah', team: 'India', teamShort: 'IND', role: 'bowler', battingOrder: 10 },
  { id: 'mm-11', name: 'Arshdeep Singh', team: 'India', teamShort: 'IND', role: 'bowler', battingOrder: 11 },

  // Australia (AUS) - using legacy bt-* IDs to preserve all foreign-key references
  { id: 'bt-1', name: 'Travis Head', team: 'Australia', teamShort: 'AUS', role: 'batter', battingOrder: 1 },
  { id: 'bt-2', name: 'David Warner', team: 'Australia', teamShort: 'AUS', role: 'batter', battingOrder: 2 },
  { id: 'bt-3', name: 'Mitchell Marsh', team: 'Australia', teamShort: 'AUS', role: 'allrounder', battingOrder: 3 },
  { id: 'bt-4', name: 'Glenn Maxwell', team: 'Australia', teamShort: 'AUS', role: 'allrounder', battingOrder: 4 },
  { id: 'bt-5', name: 'Marcus Stoinis', team: 'Australia', teamShort: 'AUS', role: 'allrounder', battingOrder: 5 },
  { id: 'bt-6', name: 'Tim David', team: 'Australia', teamShort: 'AUS', role: 'batter', battingOrder: 6 },
  { id: 'bt-7', name: 'Matthew Wade', team: 'Australia', teamShort: 'AUS', role: 'wk', battingOrder: 7 },
  { id: 'bt-8', name: 'Pat Cummins', team: 'Australia', teamShort: 'AUS', role: 'bowler', battingOrder: 8 },
  { id: 'bt-9', name: 'Mitchell Starc', team: 'Australia', teamShort: 'AUS', role: 'bowler', battingOrder: 9 },
  { id: 'bt-10', name: 'Adam Zampa', team: 'Australia', teamShort: 'AUS', role: 'bowler', battingOrder: 10 },
  { id: 'bt-11', name: 'Josh Hazlewood', team: 'Australia', teamShort: 'AUS', role: 'bowler', battingOrder: 11 },

  // England (ENG)
  { id: 'eng-1', name: 'Phil Salt', team: 'England', teamShort: 'ENG', role: 'batter', battingOrder: 1 },
  { id: 'eng-2', name: 'Jos Buttler', team: 'England', teamShort: 'ENG', role: 'wk', battingOrder: 2 },
  { id: 'eng-3', name: 'Will Jacks', team: 'England', teamShort: 'ENG', role: 'allrounder', battingOrder: 3 },
  { id: 'eng-4', name: 'Jonny Bairstow', team: 'England', teamShort: 'ENG', role: 'batter', battingOrder: 4 },
  { id: 'eng-5', name: 'Harry Brook', team: 'England', teamShort: 'ENG', role: 'batter', battingOrder: 5 },
  { id: 'eng-6', name: 'Moeen Ali', team: 'England', teamShort: 'ENG', role: 'allrounder', battingOrder: 6 },
  { id: 'eng-7', name: 'Liam Livingstone', team: 'England', teamShort: 'ENG', role: 'allrounder', battingOrder: 7 },
  { id: 'eng-8', name: 'Sam Curran', team: 'England', teamShort: 'ENG', role: 'allrounder', battingOrder: 8 },
  { id: 'eng-9', name: 'Jofra Archer', team: 'England', teamShort: 'ENG', role: 'bowler', battingOrder: 9 },
  { id: 'eng-10', name: 'Adil Rashid', team: 'England', teamShort: 'ENG', role: 'bowler', battingOrder: 10 },
  { id: 'eng-11', name: 'Mark Wood', team: 'England', teamShort: 'ENG', role: 'bowler', battingOrder: 11 },

  // Mumbai Indians (MI) - Domestic T20
  { id: 'mi-1', name: 'Rohit Sharma', team: 'Mumbai Indians', teamShort: 'MI', role: 'batter', battingOrder: 1 },
  { id: 'mi-2', name: 'Ryan Rickelton', team: 'Mumbai Indians', teamShort: 'MI', role: 'wk', battingOrder: 2 },
  { id: 'mi-3', name: 'Suryakumar Yadav', team: 'Mumbai Indians', teamShort: 'MI', role: 'batter', battingOrder: 3 },
  { id: 'mi-4', name: 'Tilak Varma', team: 'Mumbai Indians', teamShort: 'MI', role: 'batter', battingOrder: 4 },
  { id: 'mi-5', name: 'Hardik Pandya', team: 'Mumbai Indians', teamShort: 'MI', role: 'allrounder', battingOrder: 5 },
  { id: 'mi-6', name: 'Naman Dhir', team: 'Mumbai Indians', teamShort: 'MI', role: 'allrounder', battingOrder: 6 },
  { id: 'mi-7', name: 'Mitchell Santner', team: 'Mumbai Indians', teamShort: 'MI', role: 'allrounder', battingOrder: 7 },
  { id: 'mi-8', name: 'Deepak Chahar', team: 'Mumbai Indians', teamShort: 'MI', role: 'bowler', battingOrder: 8 },
  { id: 'mi-9', name: 'Trent Boult', team: 'Mumbai Indians', teamShort: 'MI', role: 'bowler', battingOrder: 9 },
  { id: 'mi-10', name: 'Jasprit Bumrah', team: 'Mumbai Indians', teamShort: 'MI', role: 'bowler', battingOrder: 10 },
  { id: 'mi-11', name: 'Karn Sharma', team: 'Mumbai Indians', teamShort: 'MI', role: 'bowler', battingOrder: 11 },

  // Royal Challengers Bengaluru (RCB) - Domestic T20
  { id: 'rcb-1', name: 'Virat Kohli', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'batter', battingOrder: 1 },
  { id: 'rcb-2', name: 'Phil Salt', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'wk', battingOrder: 2 },
  { id: 'rcb-3', name: 'Devdutt Padikkal', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'batter', battingOrder: 3 },
  { id: 'rcb-4', name: 'Rajat Patidar', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'batter', battingOrder: 4 },
  { id: 'rcb-5', name: 'Liam Livingstone', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'allrounder', battingOrder: 5 },
  { id: 'rcb-6', name: 'Jitesh Sharma', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'wk', battingOrder: 6 },
  { id: 'rcb-7', name: 'Tim David', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'batter', battingOrder: 7 },
  { id: 'rcb-8', name: 'Krunal Pandya', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'allrounder', battingOrder: 8 },
  { id: 'rcb-9', name: 'Bhuvneshwar Kumar', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'bowler', battingOrder: 9 },
  { id: 'rcb-10', name: 'Josh Hazlewood', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'bowler', battingOrder: 10 },
  { id: 'rcb-11', name: 'Yash Dayal', team: 'Royal Challengers Bengaluru', teamShort: 'RCB', role: 'bowler', battingOrder: 11 },
];

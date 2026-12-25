import type { PredictionBucket } from '../shared/types.ts';

export const BUCKET_ORDER: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrent = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrent}`;
}

export function calculateRunRate(runs: number, legalBalls: number): string {
  if (legalBalls <= 0) return '0.00';
  return ((runs * 6) / legalBalls).toFixed(2);
}

export function calculateRequiredRunRate(
  target: number | null,
  runs: number,
  legalBalls: number,
  oversPerInnings: number,
): string | null {
  if (target === null) return null;
  const remainingRuns = Math.max(0, target - runs);
  const remainingBalls = Math.max(0, oversPerInnings * 6 - legalBalls);
  if (remainingRuns === 0) return '0.00';
  if (remainingBalls === 0) return null;
  return ((remainingRuns * 6) / remainingBalls).toFixed(2);
}

export function calculateStrikeRate(runs: number, ballsFaced: number): string {
  if (ballsFaced <= 0) return '0.0';
  return ((runs * 100) / ballsFaced).toFixed(1);
}

export function calculateEconomy(runsConceded: number, ballsBowled: number): string {
  if (ballsBowled <= 0) return '0.00';
  return ((runsConceded * 6) / ballsBowled).toFixed(2);
}

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): 10 | 3 | 0 {
  const actualBucket = runsToBucket(actualRuns);
  if (predicted === actualBucket) return 10;
  const predictedIdx = BUCKET_ORDER.indexOf(predicted);
  const actualIdx = BUCKET_ORDER.indexOf(actualBucket);
  if (Math.abs(predictedIdx - actualIdx) === 1) return 3;
  return 0;
}

/**
 * Cricket over indexing:
 * - legalBalls = 0 -> current over about to begin is 1 (no ball bowled yet, so over 1 is still predictable!)
 * - legalBalls = 1..5 -> over 1 is in progress (locked); next predictable over is 2
 * - legalBalls = 6 -> over 1 just finished; over 2 has not started yet, so over 2 is predictable!
 */
export function getOverPredictionState(legalBalls: number, oversPerInnings: number) {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsIntoCurrentOver = legalBalls % 6;
  const activeOverNumber = completedOvers + 1;
  // Next over that has NOT yet had any legal delivery bowled
  const nextPredictableOver = ballsIntoCurrentOver === 0 ? completedOvers + 1 : completedOvers + 2;
  const canPredict = nextPredictableOver <= oversPerInnings;

  return {
    completedOvers,
    ballsIntoCurrentOver,
    activeOverNumber,
    nextPredictableOver,
    isActiveOverLocked: ballsIntoCurrentOver > 0,
    canPredict,
  };
}

export interface BallOutcome {
  runsBat: number;
  runsExtra: number;
  runsTotal: number;
  extraType: 'WD' | 'NB' | 'B' | 'LB' | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  isBoundary: boolean;
  chip: string;
  commentaryTemplate: string;
}

const WICKET_TYPES = [
  'caught at deep mid-wicket',
  'bowled clean through the gate',
  'lbw given plumb',
  'caught behind by the keeper',
  'caught at long-on',
  'caught at point',
];

function pickTemplate(templates: string[], randomFn: () => number): string {
  const idx = Math.min(templates.length - 1, Math.floor(randomFn() * templates.length));
  return templates[idx] ?? templates[0]!;
}

export function isImportantDelivery(ball: {
  isWicket: boolean;
  runsBat: number;
  isBoundary: boolean;
}): boolean {
  const configured = (process.env.AI_COMMENTARY_EVENTS ?? 'wicket,six')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (ball.isWicket && configured.includes('wicket')) return true;
  if (ball.runsBat === 6 && configured.includes('six')) return true;
  if (ball.runsBat === 4 && configured.includes('four')) return true;
  return false;
}

export function generateBallOutcome(
  randomFn: () => number = Math.random,
  context: {
    batterName: string;
    bowlerName: string;
    isPowerplay: boolean;
    isDeath: boolean;
  },
): BallOutcome {
  const r = randomFn();
  const { batterName, bowlerName, isPowerplay, isDeath } = context;

  // Extras (~6% combined): WD and NB are NOT legal deliveries
  if (r < 0.032) {
    return {
      runsBat: 0,
      runsExtra: 1,
      runsTotal: 1,
      extraType: 'WD',
      isLegal: false,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: 'WD',
      commentaryTemplate: pickTemplate(
        [
          `Wide down the leg side by ${bowlerName}; extra run added and the ball is rebowled.`,
          `${bowlerName} strays outside the tramline; wide called and ${batterName} stays on strike.`,
          `Too wide from ${bowlerName}; umpire stretches arms for an extra run.`,
        ],
        randomFn,
      ),
    };
  }
  if (r < 0.05) {
    const bonus = randomFn() < 0.35 ? 4 : randomFn() < 0.5 ? 1 : 0;
    return {
      runsBat: bonus,
      runsExtra: 1,
      runsTotal: 1 + bonus,
      extraType: 'NB',
      isLegal: false,
      isWicket: false,
      wicketType: null,
      isBoundary: bonus >= 4,
      chip: bonus > 0 ? `NB+${bonus}` : 'NB',
      commentaryTemplate:
        bonus > 0
          ? `No-ball! ${bowlerName} oversteps and ${batterName} takes ${bonus} more off the free hit setup.`
          : `No-ball called against ${bowlerName} for overstepping; free hit incoming.`,
    };
  }
  if (r < 0.068) {
    const byeRuns = randomFn() < 0.78 ? 1 : 2;
    return {
      runsBat: 0,
      runsExtra: byeRuns,
      runsTotal: byeRuns,
      extraType: 'LB',
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: `${byeRuns}LB`,
      commentaryTemplate: `Deflected off the pads of ${batterName}; they scamper ${byeRuns} leg bye${byeRuns > 1 ? 's' : ''}.`,
    };
  }

  // Wicket chance (~5.5% in middle, slightly higher in death)
  const wicketThreshold = isDeath ? 0.135 : 0.122;
  if (r < wicketThreshold) {
    const wicketIdx = Math.floor(randomFn() * WICKET_TYPES.length);
    const wicketType = WICKET_TYPES[wicketIdx] ?? 'caught at long-on';
    return {
      runsBat: 0,
      runsExtra: 0,
      runsTotal: 0,
      extraType: null,
      isLegal: true,
      isWicket: true,
      wicketType,
      isBoundary: false,
      chip: 'W',
      commentaryTemplate: pickTemplate(
        [
          `WICKET! ${batterName} departs, ${wicketType} off ${bowlerName}.`,
          `Big breakthrough for ${bowlerName}! ${batterName} is out, ${wicketType}.`,
          `OUT! ${bowlerName} strikes and sends ${batterName} back, ${wicketType}.`,
        ],
        randomFn,
      ),
    };
  }

  // Scoring shots tuned for lively T20 pace
  const boundaryBoost = isDeath ? 0.06 : isPowerplay ? 0.03 : 0;
  if (r < 0.34 - boundaryBoost) {
    return {
      runsBat: 0,
      runsExtra: 0,
      runsTotal: 0,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: '0',
      commentaryTemplate: pickTemplate(
        [
          `Dot ball. ${bowlerName} hits a tight length and ${batterName} defends solidly.`,
          `No run. Back-of-a-length delivery from ${bowlerName}, tucked straight to mid-wicket by ${batterName}.`,
          `Tight line by ${bowlerName}; ${batterName} watches it closely and leaves it alone.`,
          `Good pressure from ${bowlerName}; ${batterName} finds the fielder at cover.`,
        ],
        randomFn,
      ),
    };
  }
  if (r < 0.67 - boundaryBoost) {
    return {
      runsBat: 1,
      runsExtra: 0,
      runsTotal: 1,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: '1',
      commentaryTemplate: pickTemplate(
        [
          `${batterName} pushes ${bowlerName} into the gap for a brisk single.`,
          `Worked softly off the hips by ${batterName} for one to keep the strike rotating.`,
          `Tapped into the off side by ${batterName}; easy single taken off ${bowlerName}.`,
          `Drilled down to long-on by ${batterName} for a controlled single.`,
        ],
        randomFn,
      ),
    };
  }
  if (r < 0.78 - boundaryBoost * 0.5) {
    return {
      runsBat: 2,
      runsExtra: 0,
      runsTotal: 2,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: '2',
      commentaryTemplate: pickTemplate(
        [
          `Placed finely in the deep by ${batterName}; comfortable pair taken off ${bowlerName}.`,
          `Driven into the pocket between cover and extra cover; ${batterName} races back for two.`,
          `Clipped through square leg by ${batterName} and they turn hard for a couple.`,
        ],
        randomFn,
      ),
    };
  }
  if (r < 0.805) {
    return {
      runsBat: 3,
      runsExtra: 0,
      runsTotal: 3,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: false,
      chip: '3',
      commentaryTemplate: `Superb running! ${batterName} drives past cover and collects three before the throw.`,
    };
  }
  if (r < 0.925 - boundaryBoost * 0.35) {
    return {
      runsBat: 4,
      runsExtra: 0,
      runsTotal: 4,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: true,
      chip: '4',
      commentaryTemplate: pickTemplate(
        [
          `FOUR! Cracked through the covers by ${batterName} off ${bowlerName}.`,
          `FOUR! Short and punished — ${batterName} pulls ${bowlerName} racing to the rope.`,
          `FOUR! Crisp timing from ${batterName}, threading the gap past backward point.`,
        ],
        randomFn,
      ),
    };
  }

  return {
    runsBat: 6,
    runsExtra: 0,
    runsTotal: 6,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    isBoundary: true,
    chip: '6',
    commentaryTemplate: pickTemplate(
      [
        `SIX! ${batterName} launches ${bowlerName} clean over the boundary rope.`,
        `SIX! Full arc of the bat and ${batterName} sends ${bowlerName} deep into the stands.`,
        `SIX! Picked up effortlessly by ${batterName} off ${bowlerName} over mid-wicket.`,
      ],
      randomFn,
    ),
  };
}

export function chipCategory(chip: string): 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra' {
  if (chip === 'W') return 'wicket';
  if (chip === '6') return 'six';
  if (chip === '4') return 'four';
  if (chip.startsWith('WD') || chip.startsWith('NB') || chip.endsWith('LB') || chip.endsWith('B')) {
    return 'extra';
  }
  if (chip === '0') return 'dot';
  return 'run';
}

// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InningsSummarySection } from '../src/components/InningsSummarySection.tsx';
import type { InningsSummaryDTO } from '../src/shared/types.ts';

describe('InningsSummarySection UI rendering', () => {
  it('renders empty state cleanly when no innings summaries exist', () => {
    render(<InningsSummarySection summaries={[]} />);
    expect(screen.getByText('Completed Innings Summaries')).toBeTruthy();
    expect(
      screen.getByText(/appears automatically once an innings finishes/i),
    ).toBeTruthy();
  });

  it('renders loading skeleton when loading=true', () => {
    render(<InningsSummarySection summaries={[]} loading />);
    expect(screen.getByLabelText('Loading innings summary')).toBeTruthy();
  });

  it('renders innings summary with team score, source indicator, and exactly 3 highlights', () => {
    const sample: InningsSummaryDTO = {
      id: 'sum-1',
      cycleNumber: 1,
      innings: 1,
      battingTeam: 'Mumbai Strikers',
      runs: 182,
      wickets: 4,
      overs: '20.0',
      runRate: '9.10',
      highlights: [
        'Mumbai Strikers posted 182/4 in 20.0 overs at 9.10 RPO.',
        'Top batter: Aarav Mehta scored 74 off 44 balls.',
        'Top bowler: Vikram Nair finished with 2/31 in 4.0 overs.',
      ],
      summaryText: 'Mumbai Strikers finished innings 1 strongly on 182/4.',
      source: 'gemini',
      createdAt: new Date().toISOString(),
    };

    render(<InningsSummarySection summaries={[sample]} />);

    expect(screen.getByText('Mumbai Strikers · Innings 1')).toBeTruthy();
    expect(screen.getByText('AI Summary')).toBeTruthy();
    expect(screen.getByText('182/4 (20.0 ov · RR 9.10)')).toBeTruthy();
    expect(screen.getByText('Mumbai Strikers finished innings 1 strongly on 182/4.')).toBeTruthy();

    const listItems = screen.getAllByRole('listitem');
    expect(listItems).toHaveLength(3);
    expect(screen.getByText(/Aarav Mehta scored 74 off 44 balls/)).toBeTruthy();
    expect(screen.getByText(/Vikram Nair finished with 2\/31/)).toBeTruthy();
  });
});

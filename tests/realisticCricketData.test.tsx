// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { matches, users } from '../src/db/schema.ts';
import { ensureDemoMatchSeeded } from '../src/server/cricketEngine.ts';
import { TeamBadge } from '../src/components/TeamBadge.tsx';
import { eq } from 'drizzle-orm';

describe('TeamBadge asset policy & production seeding guards', () => {
  beforeAll(async () => {
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('never seeds fictional matches when NODE_ENV is production without ENABLE_DEMO_SIMULATOR', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSim = process.env.ENABLE_DEMO_SIMULATOR;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_DEMO_SIMULATOR;

      const db = getDb();
      await db.insert(users).values({
        email: 'preserve_beta@krikbuzz.test',
        name: 'Beta User',
        passwordHash: 'hash',
        role: 'fan',
        emailVerified: true,
      });

      await ensureDemoMatchSeeded();

      const allMatches = await db.select().from(matches);
      expect(allMatches).toHaveLength(0);

      const [preservedUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, 'preserve_beta@krikbuzz.test'));
      expect(preservedUser?.name).toBe('Beta User');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSim !== undefined) process.env.ENABLE_DEMO_SIMULATOR = prevSim;
    }
  });

  it('renders official logoUrl images with fallback to typographic monogram on error (no fake shields)', () => {
    render(
      <div>
        <TeamBadge
          team="Mumbai Indians"
          shortName="MI"
          logoUrl="https://example.com/logos/mi.png"
          showLabel
        />
        <TeamBadge team="Royal Challengers Bengaluru" shortName="RCB" showLabel />
      </div>,
    );

    const logoImg = screen.getByAltText('Mumbai Indians logo') as HTMLImageElement;
    expect(logoImg).toBeTruthy();
    expect(logoImg.getAttribute('referrerpolicy')).toBe('no-referrer');

    // Simulate broken remote logo URL -> falls back to honest MI monogram
    fireEvent.error(logoImg);
    expect(screen.getByLabelText('Mumbai Indians monogram').textContent).toBe('MI');
    expect(screen.getByLabelText('Royal Challengers Bengaluru monogram').textContent).toBe('RCB');
    expect(screen.queryByLabelText('Mumbai Indians Crest')).toBeNull();
    expect(screen.queryByLabelText('Royal Challengers Bengaluru Crest')).toBeNull();
  });

  it('renders accurate national country flags for men and women international teams', () => {
    render(
      <div>
        <TeamBadge team="India" shortName="IND" />
        <TeamBadge team="India Women" shortName="IND-W" />
        <TeamBadge team="Australia" shortName="AUS" />
        <TeamBadge team="England" shortName="ENG" />
        <TeamBadge team="New Zealand" shortName="NZ" />
        <TeamBadge team="West Indies" shortName="WI" />
      </div>,
    );

    expect(screen.getAllByLabelText('Flag of India')).toHaveLength(2);
    expect(screen.getByLabelText('Flag of Australia')).toBeTruthy();
    expect(screen.getByLabelText('Flag of England')).toBeTruthy();
    expect(screen.getByLabelText('Flag of New Zealand')).toBeTruthy();
    expect(screen.getByLabelText('West Indies team monogram')).toBeTruthy();
  });
});

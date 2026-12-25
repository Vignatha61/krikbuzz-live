// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GoogleSignInButton } from '../src/components/GoogleSignInButton.tsx';
import { api, ApiError } from '../src/lib/api.ts';
import type { PublicUser } from '../src/shared/types.ts';

const TEST_USER: PublicUser = {
  id: 'u-google-1',
  email: 'fan@example.com',
  name: 'Google Fan',
  role: 'fan',
  emailVerified: true,
  authProvider: 'google',
  createdAt: '2026-12-25T00:00:00.000Z',
};

describe('GoogleSignInButton popup-to-main-window handoff', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('accepts OAUTH_AUTH_SUCCESS from exact callbackOrigin and passes clientProof once', async () => {
    const fakePopup = { closed: false } as Window;
    vi.spyOn(window, 'open').mockReturnValue(fakePopup);
    vi.spyOn(api, 'googleAuthUrl').mockResolvedValueOnce({
      url: 'https://ais-pre.example.run.app/auth/google/start?state=s1&p=p1',
      callbackOrigin: 'https://ais-pre.example.run.app',
      crossOrigin: true,
      clientProof: 'proof-secret-123',
    });
    const claimSpy = vi
      .spyOn(api, 'claimGoogleSession')
      .mockResolvedValueOnce({ token: 'jwt-1', user: TEST_USER });
    const onAuthenticated = vi.fn();
    const onError = vi.fn();

    render(<GoogleSignInButton onAuthenticated={onAuthenticated} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: /Continue with Google/i }));

    await waitFor(() => {
      expect(window.open).toHaveBeenCalledTimes(1);
    });

    // Untrusted origin message must be ignored
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          source: fakePopup,
          data: { type: 'OAUTH_AUTH_SUCCESS' },
        }),
      );
    });
    expect(claimSpy).not.toHaveBeenCalled();

    // Exact callbackOrigin from the opened popup completes sign-in
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://ais-pre.example.run.app',
          source: fakePopup,
          data: { type: 'OAUTH_AUTH_SUCCESS' },
        }),
      );
    });

    await waitFor(() => {
      expect(onAuthenticated).toHaveBeenCalledWith('jwt-1', TEST_USER);
    });
    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(claimSpy).toHaveBeenCalledWith('proof-secret-123');
    expect(onError).not.toHaveBeenCalled();
  });

  it('claims session on popup close when opener message is severed and does not double-claim', async () => {
    vi.useFakeTimers();
    const fakePopup = { closed: false };
    vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);
    vi.spyOn(api, 'googleAuthUrl').mockResolvedValueOnce({
      url: 'https://ais-pre.example.run.app/auth/google/start?state=s2&p=p2',
      callbackOrigin: 'https://ais-pre.example.run.app',
      crossOrigin: true,
      clientProof: 'proof-severed-456',
    });
    const claimSpy = vi
      .spyOn(api, 'claimGoogleSession')
      .mockResolvedValueOnce({ token: 'jwt-2', user: TEST_USER });
    const onAuthenticated = vi.fn();
    const onError = vi.fn();

    render(<GoogleSignInButton onAuthenticated={onAuthenticated} onError={onError} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Continue with Google/i }));
      await Promise.resolve();
    });

    // Simulate COOP severing window.opener so only popup.closed fires
    fakePopup.closed = true;
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(claimSpy).toHaveBeenCalledWith('proof-severed-456');
    expect(onAuthenticated).toHaveBeenCalledWith('jwt-2', TEST_USER);
    expect(onError).not.toHaveBeenCalled();
  });

  it('shows a clear error when popup closes without completing sign-in instead of failing silently', async () => {
    vi.useFakeTimers();
    const fakePopup = { closed: false };
    vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);
    vi.spyOn(api, 'googleAuthUrl').mockResolvedValueOnce({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s3',
      callbackOrigin: window.location.origin,
      crossOrigin: false,
      clientProof: 'proof-incomplete',
    });
    vi.spyOn(api, 'claimGoogleSession').mockRejectedValueOnce(
      new ApiError(401, 'Google sign-in did not complete or expired. Please try again.'),
    );
    const onAuthenticated = vi.fn();
    const onError = vi.fn();

    render(<GoogleSignInButton onAuthenticated={onAuthenticated} onError={onError} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Continue with Google/i }));
      await Promise.resolve();
    });

    fakePopup.closed = true;
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Google sign-in did not complete. Please try again.');
  });

  it('surfaces persisted server OAuth errors received after popup closes', async () => {
    vi.useFakeTimers();
    const fakePopup = { closed: false };
    vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);
    vi.spyOn(api, 'googleAuthUrl').mockResolvedValueOnce({
      url: 'https://ais-pre.example.run.app/auth/google/start?state=s4&p=p4',
      callbackOrigin: 'https://ais-pre.example.run.app',
      crossOrigin: true,
      clientProof: 'proof-cancelled',
    });
    vi.spyOn(api, 'claimGoogleSession').mockRejectedValueOnce(
      new ApiError(400, 'Google sign-in was cancelled.'),
    );
    const onAuthenticated = vi.fn();
    const onError = vi.fn();

    render(<GoogleSignInButton onAuthenticated={onAuthenticated} onError={onError} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Continue with Google/i }));
      await Promise.resolve();
    });

    fakePopup.closed = true;
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Google sign-in was cancelled.');
  });
});

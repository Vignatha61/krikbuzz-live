// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AccountSettingsModal } from '../src/components/AccountSettingsModal.tsx';
import type { PublicUser } from '../src/shared/types.ts';

const mockUser: PublicUser = {
  id: 'user-test-123',
  email: 'fan@krikbuzz.test',
  name: 'Test Fan',
  role: 'fan',
  emailVerified: true,
  authProvider: 'local',
  createdAt: new Date().toISOString(),
};

interface TestHarnessProps {
  onParentRender?: () => void;
}

// Harness that simulates App.tsx background updates (e.g. scoreboard ticks, balls arriving)
function TestHarness({ onParentRender }: TestHarnessProps) {
  const [tick, setTick] = useState(0);
  const [modalOpen, setModalOpen] = useState(true);

  if (onParentRender) {
    onParentRender();
  }

  return (
    <div>
      <button data-testid="force-tick" onClick={() => setTick((t) => t + 1)}>
        Tick {tick}
      </button>
      <AccountSettingsModal
        open={modalOpen}
        user={mockUser}
        onClose={() => setModalOpen(false)}
        onPasswordChanged={() => {}}
      />
    </div>
  );
}

describe('AccountSettingsModal input focus and state stability regression suite', () => {
  it('does not have autoFocus on any password input', () => {
    render(
      <AccountSettingsModal
        open={true}
        user={mockUser}
        onClose={() => {}}
        onPasswordChanged={() => {}}
      />,
    );

    const currentInput = screen.getByLabelText(/^Current password$/i, { selector: 'input' });
    const newInput = screen.getByLabelText(/^New password$/i, { selector: 'input' });
    const confirmInput = screen.getByLabelText(/^Confirm new password$/i, { selector: 'input' });

    expect(currentInput.getAttribute('autofocus')).toBeNull();
    expect(newInput.getAttribute('autofocus')).toBeNull();
    expect(confirmInput.getAttribute('autofocus')).toBeNull();
  });

  it('focuses New Password, repeatedly re-renders parent, and verifies typed characters never enter Current Password', () => {
    const parentRenderSpy = vi.fn();
    const { getByTestId } = render(<TestHarness onParentRender={parentRenderSpy} />);

    const currentInput = screen.getByLabelText(/^Current password$/i, {
      selector: 'input',
    }) as HTMLInputElement;
    const newInput = screen.getByLabelText(/^New password$/i, {
      selector: 'input',
    }) as HTMLInputElement;
    const tickButton = getByTestId('force-tick');

    // 1. Initially both fields are empty
    expect(currentInput.value).toBe('');
    expect(newInput.value).toBe('');

    // 2. User clicks and focuses New Password
    act(() => {
      newInput.focus();
    });
    expect(document.activeElement).toBe(newInput);

    // 3. User types into New Password
    act(() => {
      fireEvent.change(newInput, { target: { value: 'NewSecurePass123!' } });
    });
    expect(newInput.value).toBe('NewSecurePass123!');
    expect(currentInput.value).toBe('');

    // 4. Repeatedly re-render the parent (simulating live scoreboard updates / WebSocket messages arriving)
    for (let i = 0; i < 10; i++) {
      act(() => {
        fireEvent.click(tickButton);
      });
      // Verification: characters remain in New Password and NEVER enter Current Password
      expect(newInput.value).toBe('NewSecurePass123!');
      expect(currentInput.value).toBe('');
      expect(document.activeElement).toBe(newInput);
    }

    // 5. User now types into Current Password and verifies both maintain independent values across re-renders
    act(() => {
      currentInput.focus();
      fireEvent.change(currentInput, { target: { value: 'CurrentPass098#' } });
    });
    expect(currentInput.value).toBe('CurrentPass098#');
    expect(newInput.value).toBe('NewSecurePass123!');

    // More background parent re-renders
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.click(tickButton);
      });
      expect(currentInput.value).toBe('CurrentPass098#');
      expect(newInput.value).toBe('NewSecurePass123!');
    }
  });

  it('uses subtle neutral focus styling without bright blue rings', () => {
    render(
      <AccountSettingsModal
        open={true}
        user={mockUser}
        onClose={() => {}}
        onPasswordChanged={() => {}}
      />,
    );

    const inputs = [
      screen.getByLabelText(/^Current password$/i, { selector: 'input' }),
      screen.getByLabelText(/^New password$/i, { selector: 'input' }),
      screen.getByLabelText(/^Confirm new password$/i, { selector: 'input' }),
    ];

    for (const input of inputs) {
      const cls = input.className;
      expect(cls).toContain('outline-none');
      expect(cls).toContain('focus:outline-none');
      expect(cls).toContain('focus:border-[var(--kb-text-muted)]');
      expect(cls).toContain('focus:ring-1');
      // Must not contain bright blue accent rings
      expect(cls).not.toContain('focus:border-[var(--kb-accent)]');
      expect(cls).not.toContain('focus:ring-blue');
    }
  });
});

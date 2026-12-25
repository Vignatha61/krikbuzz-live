// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AskMatchPanel } from '../src/components/AskMatchPanel.tsx';
import { api } from '../src/lib/api.ts';

class MockSpeechRecognition {
  static lastInstance: MockSpeechRecognition | null = null;
  lang = '';
  interimResults = false;
  continuous = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: ((event: { resultIndex: number; results: Array<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    MockSpeechRecognition.lastInstance = this;
  }

  start() {
    this.started = true;
    this.onstart?.();
  }

  stop() {
    this.stopped = true;
    this.onend?.();
  }

  abort() {
    this.aborted = true;
    this.onend?.();
  }
}

describe('Bonus 3 — Voice Ask the Match', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    MockSpeechRecognition.lastInstance = null;
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
    delete (window as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
  });

  it('gracefully disables microphone when SpeechRecognition is unsupported', () => {
    render(<AskMatchPanel matchId="demo" />);
    const micBtn = screen.getByRole('button', { name: /Voice input unavailable/i }) as HTMLButtonElement;
    expect(micBtn.disabled).toBe(true);
    expect(screen.getByText(/Voice input is not supported in this browser/i)).toBeTruthy();
  });

  it('captures editable transcript without auto-submitting and submits on explicit user action', async () => {
    (window as unknown as { SpeechRecognition: typeof MockSpeechRecognition }).SpeechRecognition =
      MockSpeechRecognition;
    const askSpy = vi.spyOn(api, 'askMatch').mockResolvedValue({
      answer: 'Current score is 112/3 in 13.0 overs.',
      refused: false,
      grounded: true,
    } as never);

    render(<AskMatchPanel matchId="demo" />);
    const micBtn = screen.getByRole('button', { name: /Start voice input/i });
    fireEvent.click(micBtn);

    expect(MockSpeechRecognition.lastInstance?.started).toBe(true);
    expect(screen.getByText(/Listening…/i)).toBeTruthy();

    MockSpeechRecognition.lastInstance?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'What is the current score?' } }],
    });

    const input = (await screen.findByLabelText(/Ask a question about this match/i)) as HTMLInputElement;
    expect(input.value).toBe('What is the current score?');
    expect(askSpy).not.toHaveBeenCalled();

    // User can edit the dictated transcript before submitting
    fireEvent.change(input, { target: { value: 'What is the current score and run rate?' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit match question/i }));

    await waitFor(() => {
      expect(askSpy).toHaveBeenCalledWith('demo', 'What is the current score and run rate?');
      expect(screen.getByText('Current score is 112/3 in 13.0 overs.')).toBeTruthy();
    });
  });

  it('shows clear message on microphone permission denial and aborts on unmount', async () => {
    (window as unknown as { webkitSpeechRecognition: typeof MockSpeechRecognition }).webkitSpeechRecognition =
      MockSpeechRecognition;

    const { unmount } = render(<AskMatchPanel matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: /Start voice input/i }));
    const instance = MockSpeechRecognition.lastInstance!;
    instance.onerror?.({ error: 'not-allowed' });

    expect(await screen.findByText(/Microphone permission denied/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Start voice input/i }));
    const activeInstance = MockSpeechRecognition.lastInstance!;
    unmount();
    expect(activeInstance.aborted).toBe(true);
  });

  it('supports optional SpeechSynthesis read-aloud and Stop speaking control', async () => {
    const speakSpy = vi.fn();
    const cancelSpy = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { speak: speakSpy, cancel: cancelSpy },
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: class {
        text: string;
        lang = '';
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    });
    vi.spyOn(api, 'askMatch').mockResolvedValue({
      answer: 'Top batter is R. Sharma with 54 runs.',
      refused: false,
      grounded: true,
    } as never);

    render(<AskMatchPanel matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: /Who is the top batter so far\?/i }));
    const readBtn = await screen.findByRole('button', { name: /Read answer aloud/i });
    fireEvent.click(readBtn);

    expect(speakSpy).toHaveBeenCalledTimes(1);
    const stopButtons = await screen.findAllByRole('button', { name: /Stop speaking/i });
    fireEvent.click(stopButtons[0]!);
    expect(cancelSpy).toHaveBeenCalled();
  });
});

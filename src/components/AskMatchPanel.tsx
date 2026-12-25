import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Mic, MicOff, Send, Square, Volume2 } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';

interface AskMatchPanelProps {
  matchId: string;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
  refused: boolean;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

const SAMPLE_QUESTIONS = [
  'What is the current score and run rate?',
  'Who is the top batter so far?',
  'Who is the leading wicket-taker?',
  'How many fours, sixes, and extras so far?',
];

export function AskMatchPanel({ matchId }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QaItem[]>([]);

  const [voiceState, setVoiceState] = useState<'idle' | 'listening' | 'error'>('idle');
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [speakingItemId, setSpeakingItemId] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextRef = useRef<string>('');
  const speechSupported = getSpeechRecognitionCtor() !== null;
  const ttsSupported = isSpeechSynthesisSupported();

  const stopVoiceCapture = useCallback((abort = false) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (abort) {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        // Ignore already-stopped recognition errors
      }
    }
    setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
  }, []);

  const stopSpeaking = useCallback(() => {
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }
    setSpeakingItemId(null);
  }, []);

  useEffect(() => {
    const handleVisibilityOrHide = () => {
      if (document.visibilityState === 'hidden') {
        stopVoiceCapture(true);
        stopSpeaking();
      }
    };
    const handlePageHide = () => {
      stopVoiceCapture(true);
      stopSpeaking();
    };
    document.addEventListener('visibilitychange', handleVisibilityOrHide);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrHide);
      window.removeEventListener('pagehide', handlePageHide);
      stopVoiceCapture(true);
      stopSpeaking();
    };
  }, [stopSpeaking, stopVoiceCapture]);

  const handleToggleVoice = () => {
    if (voiceState === 'listening') {
      stopVoiceCapture(false);
      setVoiceStatus('Listening stopped. Review your question before submitting.');
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceState('error');
      setVoiceStatus('Voice input is not supported in this browser.');
      return;
    }

    setError(null);
    baseTextRef.current = question.trim();

    try {
      const recognition = new Ctor();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setVoiceState('listening');
        setVoiceStatus('Listening… speak your match question.');
      };

      recognition.onresult = (event) => {
        let finalTranscript = '';
        let interimTranscript = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? '';
          if (result?.isFinal) {
            finalTranscript += text;
          } else {
            interimTranscript += text;
          }
        }
        const combinedSpoken = `${finalTranscript} ${interimTranscript}`.trim();
        const prefix = baseTextRef.current;
        const merged = prefix && combinedSpoken ? `${prefix} ${combinedSpoken}` : combinedSpoken || prefix;
        setQuestion(merged.slice(0, 280));
        if (finalTranscript.trim().length > 0) {
          setVoiceStatus('Transcript ready. Review or edit, then click Submit.');
        }
      };

      recognition.onerror = (event) => {
        const code = event?.error ?? 'unknown';
        recognitionRef.current = null;
        setVoiceState('error');
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setVoiceStatus('Microphone permission denied. Allow microphone access or type your question.');
        } else if (code === 'no-speech') {
          setVoiceStatus('No speech detected. Try again or type your question.');
        } else if (code === 'audio-capture') {
          setVoiceStatus('No microphone found. Type your question instead.');
        } else if (code === 'aborted') {
          setVoiceState('idle');
          setVoiceStatus('Voice capture stopped.');
        } else {
          setVoiceStatus('Voice recognition error. Please type your question.');
        }
      };

      recognition.onend = () => {
        recognitionRef.current = null;
        setVoiceState((prev) => (prev === 'listening' ? 'idle' : prev));
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setVoiceState('error');
      setVoiceStatus('Could not start voice capture. Check microphone permissions.');
    }
  };

  const handleReadAloud = (item: QaItem) => {
    if (!ttsSupported) return;
    if (speakingItemId === item.id) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    try {
      const utterance = new window.SpeechSynthesisUtterance(item.answer);
      utterance.lang = 'en-US';
      utterance.onend = () => setSpeakingItemId(null);
      utterance.onerror = () => setSpeakingItemId(null);
      setSpeakingItemId(item.id);
      window.speechSynthesis.speak(utterance);
    } catch {
      setSpeakingItemId(null);
    }
  };

  const ask = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (trimmed.length < 2) return;
    stopVoiceCapture(true);
    setVoiceStatus(null);
    setError(null);
    setLoading(true);
    try {
      const res = await api.askMatch(matchId, trimmed);
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          question: trimmed,
          answer: res.answer,
          refused: res.refused,
        },
        ...prev,
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to answer question right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(question);
  };

  return (
    <section
      aria-label="Ask the Match assistant"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5"
    >
      <h2 className="text-base font-semibold text-[var(--kb-text)]">Ask the Match</h2>
      <p className="mt-1 text-sm text-[var(--kb-text-muted)]">
        Answers strictly from stored match statistics. Unsupported or unrelated questions are declined.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {SAMPLE_QUESTIONS.map((sample) => (
          <button
            key={sample}
            type="button"
            disabled={loading}
            onClick={() => void ask(sample)}
            className="min-h-[38px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--kb-text-body)] hover:border-[var(--kb-accent)] hover:text-[var(--kb-text)] disabled:opacity-50 transition-colors"
          >
            {sample}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-4 flex items-center gap-2">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about this match
        </label>
        <input
          id="ask-input"
          type="text"
          maxLength={280}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about score, batters, bowlers, overs, or extras..."
          className="min-h-[44px] flex-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] focus:border-[var(--kb-accent)]"
        />
        <button
          type="button"
          onClick={handleToggleVoice}
          disabled={loading || !speechSupported}
          aria-pressed={voiceState === 'listening'}
          aria-label={
            !speechSupported
              ? 'Voice input unavailable in this browser'
              : voiceState === 'listening'
                ? 'Stop listening'
                : 'Start voice input'
          }
          title={
            !speechSupported
              ? 'Voice input not supported in this browser'
              : voiceState === 'listening'
                ? 'Stop listening'
                : 'Ask using microphone (review before submitting)'
          }
          className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border px-3 text-sm font-medium transition-colors shrink-0 ${
            voiceState === 'listening'
              ? 'border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] text-[var(--kb-error-text)]'
              : 'border-[var(--kb-border)] bg-[var(--kb-surface-2)] text-[var(--kb-text-body)] hover:border-[var(--kb-accent)] hover:text-[var(--kb-text)] disabled:opacity-50'
          }`}
        >
          {voiceState === 'listening' ? (
            <MicOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Mic className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <button
          type="submit"
          disabled={loading || question.trim().length < 2}
          aria-label="Submit match question"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-[var(--kb-accent)] px-4 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-50 transition-colors shrink-0"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--kb-text-muted)]" aria-live="polite">
        <span>
          {voiceStatus ??
            (!speechSupported
              ? 'Voice input is not supported in this browser — type your question above.'
              : 'Click the microphone to dictate a question; review and edit before submitting.')}
        </span>
        {speakingItemId && (
          <button
            type="button"
            onClick={stopSpeaking}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] transition-colors"
          >
            <Square className="h-3 w-3" aria-hidden="true" />
            Stop speaking
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
        >
          {error}
        </div>
      )}

      <div className="mt-5 space-y-3">
        {loading && (
          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-4 animate-pulse">
            <div className="h-3.5 w-2/3 rounded bg-[var(--kb-surface-hover)]" />
            <div className="mt-2.5 h-4 w-full rounded bg-[var(--kb-border-subtle)]" />
          </div>
        )}

        {history.length === 0 && !loading ? (
          <div className="rounded-lg border border-dashed border-[var(--kb-border)] px-4 py-8 text-center text-sm text-[var(--kb-text-subtle)]">
            Choose a quick prompt above or ask your own question about the live match.
          </div>
        ) : (
          history.map((item) => {
            const isSpeaking = speakingItemId === item.id;
            return (
              <article
                key={item.id}
                className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-medium text-[var(--kb-text-muted)]">{item.question}</div>
                  {ttsSupported && (
                    <button
                      type="button"
                      onClick={() => handleReadAloud(item)}
                      aria-label={isSpeaking ? 'Stop speaking answer' : 'Read answer aloud'}
                      className="inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-md border border-[var(--kb-border)] bg-[var(--kb-surface)] px-2 py-1 text-[11px] font-medium text-[var(--kb-text-body)] hover:text-[var(--kb-text)] transition-colors"
                    >
                      {isSpeaking ? (
                        <>
                          <Square className="h-3 w-3" aria-hidden="true" />
                          <span>Stop speaking</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3 w-3" aria-hidden="true" />
                          <span>Read aloud</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
                <p
                  className={`mt-1.5 text-sm leading-relaxed ${
                    item.refused ? 'text-[var(--kb-amber-text)]' : 'text-[var(--kb-text)]'
                  }`}
                >
                  {item.answer}
                </p>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}

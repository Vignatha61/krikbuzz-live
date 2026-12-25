import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import type { ChatMessageDTO, PublicUser } from '../shared/types.ts';

interface FanChatPanelProps {
  matchId: string;
  messages: ChatMessageDTO[];
  user: PublicUser | null;
  onOpenAuth: () => void;
  onMessageSent: (message: ChatMessageDTO) => void;
}

function formatClock(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function FanChatPanel({
  matchId,
  messages,
  user,
  onOpenAuth,
  onMessageSent,
}: FanChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setError(null);
    setSending(true);
    try {
      const res = await api.sendChat(matchId, trimmed);
      setText('');
      onMessageSent(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="Live fan chat"
      className="flex min-h-[460px] flex-col rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
        <h2 className="text-base font-semibold text-[var(--kb-text)]">Fan chat</h2>
        <span className="text-xs text-[var(--kb-text-muted)]">Moderated · 5 msgs / 10s</span>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 max-h-[420px]">
        {messages.length === 0 ? (
          <div className="py-12 text-center text-sm text-[var(--kb-text-muted)]">
            No messages yet. Share your take on this over.
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.userId === user?.id;
            return (
              <div
                key={msg.id}
                className={`rounded-lg border px-3.5 py-2.5 ${
                  isMine
                    ? 'border-[var(--kb-accent)]/45 bg-[var(--kb-accent-soft)]'
                    : 'border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--kb-text)]">
                    {msg.userName}
                    {msg.userRole === 'admin' && (
                      <span className="ml-1.5 text-[var(--kb-turf-text)]">Admin</span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
                    {formatClock(msg.createdAt)}
                  </span>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-[var(--kb-text-body)] break-words">
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-[var(--kb-divider)] bg-[var(--kb-surface-2)] p-4">
        {error && (
          <div
            role="alert"
            className="mb-3 rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3 py-2 text-xs text-[var(--kb-error-text)]"
          >
            {error}
          </div>
        )}
        {!user ? (
          <button
            type="button"
            onClick={onOpenAuth}
            className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] transition-colors"
          >
            Sign in to join fan chat
          </button>
        ) : (
          <form onSubmit={handleSubmit} className="flex items-center gap-2.5">
            <label htmlFor="chat-input" className="sr-only">
              Write a fan chat message
            </label>
            <input
              id="chat-input"
              type="text"
              maxLength={300}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="React to the delivery..."
              className="min-h-[44px] flex-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] focus:border-[var(--kb-accent)]"
            />
            <button
              type="submit"
              disabled={sending || text.trim().length === 0}
              aria-label="Send message"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-[var(--kb-accent)] px-4 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-50 transition-colors"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

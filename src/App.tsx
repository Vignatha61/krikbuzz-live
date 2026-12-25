import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  BarChart2,
  ClipboardList,
  Clock,
  Target,
  MessageSquare,
  HelpCircle,
  Radio,
  RefreshCw,
  Moon,
  Sun,
  Settings,
} from 'lucide-react';
import { api, ApiError, setAuthToken } from './lib/api.ts';
import {
  applyTheme,
  getInitialTheme,
  persistTheme,
  toggleThemeMode,
  type ThemeMode,
} from './lib/theme.ts';
import {
  loadOfflineMatchDetail,
  loadOfflineMatchesList,
  saveOfflineMatchDetail,
  saveOfflineMatchesList,
} from './lib/offlineCache.ts';
import {
  FALLBACK_POLL_HEALTHY_MS,
  FALLBACK_POLL_MAX_MS,
  STABLE_CONNECTION_MS,
  WS_RECONNECT_BASE_MS,
  WS_RECONNECT_MAX_MS,
  computePollDelayMs,
  computeReconnectDelayMs,
  isTransientHttpStatus,
  mergeChronologicalCycleBalls,
  mergeOrderedBalls,
  registerActiveMatchSocket,
  unregisterActiveMatchSocket,
  type ConnectionState,
} from './lib/realtime.ts';
import type {
  BallDTO,
  ChatMessageDTO,
  CricketSyncStatusDTO,
  LeaderboardEntryDTO,
  MatchDetailDTO,
  MatchSummaryDTO,
  PredictionDTO,
  PublicUser,
  WsServerMessage,
} from './shared/types.ts';
import { MatchListStrip } from './components/MatchListStrip.tsx';
import { ScoreboardHeader } from './components/ScoreboardHeader.tsx';
import { MatchAnalyticsPanel } from './components/MatchAnalyticsPanel.tsx';
import { MatchChartsPanel } from './components/MatchChartsPanel.tsx';
import { MatchTimelinePanel } from './components/MatchTimelinePanel.tsx';
import { CommentaryFeed } from './components/CommentaryFeed.tsx';
import { ScorecardPanel } from './components/ScorecardPanel.tsx';
import { InningsSummarySection } from './components/InningsSummarySection.tsx';
import { PredictionPanel } from './components/PredictionPanel.tsx';
import { LeaderboardCard } from './components/LeaderboardCard.tsx';
import { FanChatPanel } from './components/FanChatPanel.tsx';
import { AskMatchPanel } from './components/AskMatchPanel.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { AccountSettingsModal } from './components/AccountSettingsModal.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { WicketAlertsControl } from './components/WicketAlertsControl.tsx';

type TabKey = 'live' | 'scorecard' | 'predict' | 'chat' | 'ask';
type LiveSubTabKey = 'commentary' | 'charts' | 'timeline';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof Activity }> = [
  { key: 'live', label: 'Live', icon: Activity },
  { key: 'scorecard', label: 'Scorecard', icon: ClipboardList },
  { key: 'predict', label: 'Predict', icon: Target },
  { key: 'chat', label: 'Chat', icon: MessageSquare },
  { key: 'ask', label: 'Ask', icon: HelpCircle },
];

const LIVE_SUB_TABS: Array<{ key: LiveSubTabKey; label: string; icon: typeof Radio }> = [
  { key: 'commentary', label: 'Commentary', icon: Radio },
  { key: 'charts', label: 'Charts', icon: BarChart2 },
  { key: 'timeline', label: 'Timeline', icon: Clock },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('live');
  const [liveSubTab, setLiveSubTab] = useState<LiveSubTabKey>('commentary');
  const [matchesList, setMatchesList] = useState<MatchSummaryDTO[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [cricketStatus, setCricketStatus] = useState<CricketSyncStatusDTO | null>(null);
  const [match, setMatch] = useState<MatchDetailDTO | null>(null);
  const [balls, setBalls] = useState<BallDTO[]>([]);
  const [cycleBalls, setCycleBalls] = useState<BallDTO[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntryDTO[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageDTO[]>([]);
  const [predictions, setPredictions] = useState<PredictionDTO[]>([]);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [simulating, setSimulating] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const [offlineSnapshot, setOfflineSnapshot] = useState<{
    active: boolean;
    cachedAt: string | null;
  }>({ active: false, cachedAt: null });
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const seenBallSeqsRef = useRef<Set<number>>(new Set());
  const lastSeqRef = useRef<number>(0);
  const cycleNumberRef = useRef<number>(1);
  const seenChatIdsRef = useRef<Set<string>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const lastDetailRefreshAtRef = useRef<number>(0);
  const userRef = useRef<PublicUser | null>(null);
  const matchLoadedRef = useRef<boolean>(false);
  const selectedMatchIdRef = useRef<string | null>(null);
  const primaryTabRefs = useRef<Partial<Record<TabKey, HTMLButtonElement | null>>>({});
  const liveSubTabRefs = useRef<Partial<Record<LiveSubTabKey, HTMLButtonElement | null>>>({});
  userRef.current = user;
  selectedMatchIdRef.current = selectedMatchId;

  const mergeBalls = useCallback((incoming: BallDTO[]): number => {
    if (incoming.length === 0) return 0;
    let addedCount = 0;
    setBalls((prev) => {
      const result = mergeOrderedBalls(prev, incoming, seenBallSeqsRef.current, lastSeqRef.current);
      addedCount = result.addedCount;
      if (result.highestSeq > lastSeqRef.current) {
        lastSeqRef.current = result.highestSeq;
      }
      return result.balls;
    });
    setCycleBalls((prev) =>
      mergeChronologicalCycleBalls(prev, incoming, cycleNumberRef.current),
    );
    return addedCount;
  }, []);

  const mergeBall = useCallback(
    (incoming: BallDTO) => {
      if (incoming.cycleNumber > cycleNumberRef.current) {
        cycleNumberRef.current = incoming.cycleNumber;
      }
      mergeBalls([incoming]);
    },
    [mergeBalls],
  );

  const mergeChat = useCallback((incoming: ChatMessageDTO) => {
    if (seenChatIdsRef.current.has(incoming.id)) return;
    seenChatIdsRef.current.add(incoming.id);
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].slice(-100);
    });
  }, []);

  const hydrateCycleBalls = useCallback(async (matchId: string, cycleNumber: number) => {
    try {
      const collected: BallDTO[] = [];
      let cursor = 0;
      for (let page = 0; page < 3; page++) {
        const res = await api.getBalls(matchId, cursor, { limit: 300, cycle: cycleNumber });
        if (selectedMatchIdRef.current !== matchId || cycleNumberRef.current !== cycleNumber) {
          return;
        }
        if (res.balls.length === 0) break;
        collected.push(...res.balls);
        const maxSeq = res.balls[res.balls.length - 1]!.seq;
        if (!res.hasMore || maxSeq <= cursor) break;
        cursor = maxSeq;
      }
      if (collected.length > 0) {
        setCycleBalls((prev) => mergeChronologicalCycleBalls(prev, collected, cycleNumber));
      }
    } catch {
      // Fallback safely to recentBalls already seeded in loadMatchData
    }
  }, []);

  const loadMatchData = useCallback(
    async (matchId: string): Promise<boolean> => {
      setLoading(true);
      setLoadError(null);
      try {
        const [matchRes, lbRes, chatRes] = await Promise.all([
          api.getMatch(matchId),
          api.getLeaderboard(matchId),
          api.getChat(matchId),
        ]);

        setMatch(matchRes.match);
        const savedAt = saveOfflineMatchDetail(matchRes.match);
        const nowIso = savedAt ?? new Date().toISOString();
        setLastUpdatedAt(nowIso);
        lastDetailRefreshAtRef.current = Date.now();
        setOfflineSnapshot({ active: false, cachedAt: savedAt });
        matchLoadedRef.current = true;
        cycleNumberRef.current = matchRes.match.cycleNumber;
        setLeaderboard(lbRes.leaderboard);

        const orderedInitial = [...matchRes.match.recentBalls].sort((a, b) => a.seq - b.seq);
        seenBallSeqsRef.current = new Set(orderedInitial.map((b) => b.seq));
        lastSeqRef.current =
          orderedInitial.length > 0 ? orderedInitial[orderedInitial.length - 1]!.seq : 0;
        setBalls([...orderedInitial].reverse());
        setCycleBalls(
          mergeChronologicalCycleBalls([], orderedInitial, matchRes.match.cycleNumber),
        );

        if (matchRes.match.provider !== 'cricapi' && matchRes.match.currentSeq > 0) {
          void hydrateCycleBalls(matchId, matchRes.match.cycleNumber);
        }

        seenChatIdsRef.current = new Set(chatRes.messages.map((m) => m.id));
        setChatMessages(chatRes.messages);
        return true;
      } catch (err) {
        const cached = loadOfflineMatchDetail(matchId);
        if (cached) {
          setMatch(cached.match);
          cycleNumberRef.current = cached.match.cycleNumber;
          const orderedCached = [...cached.match.recentBalls].sort((a, b) => a.seq - b.seq);
          seenBallSeqsRef.current = new Set(orderedCached.map((b) => b.seq));
          lastSeqRef.current =
            orderedCached.length > 0 ? orderedCached[orderedCached.length - 1]!.seq : 0;
          setBalls([...orderedCached].reverse());
          setCycleBalls(
            mergeChronologicalCycleBalls([], orderedCached, cached.match.cycleNumber),
          );
          setOfflineSnapshot({ active: true, cachedAt: cached.cachedAt });
          matchLoadedRef.current = true;
          setLoadError(null);
          return false;
        }
        setLoadError(
          err instanceof ApiError ? err.message : 'Unable to reach Krikbuzz Live server.',
        );
        return false;
      } finally {
        setLoading(false);
      }
    },
    [hydrateCycleBalls],
  );

  const loadInitialData = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setLoadError(null);
    try {
      const [matchesRes, statusRes] = await Promise.all([
        api.getMatches(),
        api.getCricketStatus().catch(() => null),
      ]);

      setMatchesList(matchesRes.matches);
      saveOfflineMatchesList(matchesRes.matches);
      if (statusRes) setCricketStatus(statusRes);

      const currentId = selectedMatchIdRef.current;
      const resolvedId =
        currentId && matchesRes.matches.some((m) => m.id === currentId)
          ? currentId
          : (matchesRes.matches[0]?.id ?? null);

      setSelectedMatchId(resolvedId);

      if (!resolvedId) {
        setMatch(null);
        matchLoadedRef.current = false;
        setBalls([]);
        setCycleBalls([]);
        setLeaderboard([]);
        setChatMessages([]);
        setOfflineSnapshot({ active: false, cachedAt: null });
        setConnectionState('live');
        setLoading(false);
        setInitialLoaded(true);
        return true;
      }

      const ok = await loadMatchData(resolvedId);
      setInitialLoaded(true);
      return ok;
    } catch (err) {
      const cachedList = loadOfflineMatchesList();
      if (cachedList && cachedList.matches.length > 0) {
        setMatchesList(cachedList.matches);
        const currentId = selectedMatchIdRef.current;
        const resolvedId =
          currentId && cachedList.matches.some((m) => m.id === currentId)
            ? currentId
            : cachedList.matches[0]!.id;
        setSelectedMatchId(resolvedId);
        const cachedDetail = loadOfflineMatchDetail(resolvedId);
        if (cachedDetail) {
          setMatch(cachedDetail.match);
          cycleNumberRef.current = cachedDetail.match.cycleNumber;
          const orderedCached = [...cachedDetail.match.recentBalls].sort((a, b) => a.seq - b.seq);
          seenBallSeqsRef.current = new Set(orderedCached.map((b) => b.seq));
          lastSeqRef.current =
            orderedCached.length > 0 ? orderedCached[orderedCached.length - 1]!.seq : 0;
          setBalls([...orderedCached].reverse());
          setCycleBalls(
            mergeChronologicalCycleBalls([], orderedCached, cachedDetail.match.cycleNumber),
          );
          setOfflineSnapshot({ active: true, cachedAt: cachedDetail.cachedAt });
          matchLoadedRef.current = true;
        } else {
          setOfflineSnapshot({ active: true, cachedAt: cachedList.cachedAt });
        }
        setConnectionState('reconnecting');
        setLoadError(null);
        setLoading(false);
        setInitialLoaded(true);
        return false;
      }
      setLoadError(
        err instanceof ApiError ? err.message : 'Unable to reach Krikbuzz Live server.',
      );
      setLoading(false);
      setInitialLoaded(true);
      return false;
    }
  }, [loadMatchData]);

  const refreshMatchDetail = useCallback(async (): Promise<boolean> => {
    const id = selectedMatchIdRef.current;
    if (!id) return false;
    try {
      const res = await api.getMatch(id);
      if (res.match.cycleNumber !== cycleNumberRef.current) {
        cycleNumberRef.current = res.match.cycleNumber;
        setCycleBalls(
          mergeChronologicalCycleBalls([], res.match.recentBalls, res.match.cycleNumber),
        );
      }
      setMatch(res.match);
      const savedAt = saveOfflineMatchDetail(res.match);
      setLastUpdatedAt(savedAt ?? new Date().toISOString());
      lastDetailRefreshAtRef.current = Date.now();
      setOfflineSnapshot({ active: false, cachedAt: savedAt });
      setMatchesList((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...res.match } : m)),
      );
      matchLoadedRef.current = true;
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const handleOnlineStatus = () => {
      setIsOnline(true);
      setLiveAnnouncement('Back online. Reconnecting to live scorecard.');
      // Avoid duplicate GET bursts when a match is already selected: the WS effect coordinates reconnect & replay.
      if (!selectedMatchIdRef.current) {
        void loadInitialData();
      }
    };
    const handleOfflineStatus = () => {
      setIsOnline(false);
      setConnectionState('reconnecting');
      setOfflineSnapshot((prev) => ({
        active: true,
        cachedAt: prev.cachedAt ?? loadOfflineMatchDetail(selectedMatchIdRef.current ?? '')?.cachedAt ?? null,
      }));
      setLiveAnnouncement('You are offline. Showing last updated score.');
    };
    const handleSwUpdate = () => setSwUpdateReady(true);

    window.addEventListener('online', handleOnlineStatus);
    window.addEventListener('offline', handleOfflineStatus);
    window.addEventListener('krikbuzz:sw-need-refresh', handleSwUpdate);
    return () => {
      window.removeEventListener('online', handleOnlineStatus);
      window.removeEventListener('offline', handleOfflineStatus);
      window.removeEventListener('krikbuzz:sw-need-refresh', handleSwUpdate);
    };
  }, [loadInitialData]);

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next = toggleThemeMode(prev);
      persistTheme(next);
      setLiveAnnouncement(`Switched to ${next} mode`);
      return next;
    });
  };

  const handleSelectTab = useCallback((nextTab: TabKey, focusButton = false) => {
    setActiveTab(nextTab);
    const label = NAV_ITEMS.find((item) => item.key === nextTab)?.label ?? nextTab;
    setLiveAnnouncement(`${label} section selected`);
    if (focusButton) {
      primaryTabRefs.current[nextTab]?.focus();
    }
  }, []);

  const handlePrimaryTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % NAV_ITEMS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = NAV_ITEMS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      handleSelectTab(NAV_ITEMS[nextIdx]!.key, true);
    }
  };

  const handleSelectLiveSubTab = useCallback((nextSub: LiveSubTabKey, focusButton = false) => {
    setLiveSubTab(nextSub);
    const label = LIVE_SUB_TABS.find((item) => item.key === nextSub)?.label ?? nextSub;
    setLiveAnnouncement(`Live ${label} view selected`);
    if (focusButton) {
      liveSubTabRefs.current[nextSub]?.focus();
    }
  }, []);

  const handleLiveSubTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % LIVE_SUB_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + LIVE_SUB_TABS.length) % LIVE_SUB_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = LIVE_SUB_TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      handleSelectLiveSubTab(LIVE_SUB_TABS[nextIdx]!.key, true);
    }
  };

  const handleSelectMatch = useCallback(
    (nextId: string) => {
      if (nextId === selectedMatchIdRef.current) return;
      matchLoadedRef.current = false;
      seenBallSeqsRef.current = new Set();
      lastSeqRef.current = 0;
      seenChatIdsRef.current = new Set();
      setCycleBalls([]);
      setSelectedMatchId(nextId);
      void loadMatchData(nextId);
    },
    [loadMatchData],
  );

  const handleSyncMatches = useCallback(async () => {
    setSyncing(true);
    setLoadError(null);
    try {
      const res = await api.syncCricketData();
      setCricketStatus(res.status);
      await loadInitialData();
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Unable to sync matches.');
    } finally {
      setSyncing(false);
    }
  }, [loadInitialData]);

  // Fetch authenticated user's predictions whenever user or active match changes
  useEffect(() => {
    if (!user || !selectedMatchId) {
      setPredictions([]);
      setPredictionsLoading(false);
      return;
    }
    let active = true;
    setPredictionsLoading(true);
    void api
      .getPredictions(selectedMatchId)
      .then((res) => {
        if (active) setPredictions(res.predictions);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setPredictionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, selectedMatchId]);

  // Native WebSocket with jittered exponential backoff (1s–30s), single active socket per match,
  // stable-connection counter reset, Retry-After cooldowns, and non-overlapping REST fallback polling
  useEffect(() => {
    if (!initialLoaded || !selectedMatchId) return;
    const activeMatchId = selectedMatchId;
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let connectStallTimer: number | null = null;
    let stableTimer: number | null = null;
    let pollTimer: number | null = null;
    let pollAbortController: AbortController | null = null;
    let pollInFlight = false;
    let pollCycle = 0;
    let pollFailures = 0;
    let retryNotBeforeMs = 0;
    let lastRetryAfterMs: number | null = null;
    let lastHttpStatus: number | undefined;
    let wsOpen = false;
    let attempt = 0;
    let pollingActive = false;

    const clearConnectStallTimer = () => {
      if (connectStallTimer !== null) {
        window.clearTimeout(connectStallTimer);
        connectStallTimer = null;
      }
    };

    const clearStableTimer = () => {
      if (stableTimer !== null) {
        window.clearTimeout(stableTimer);
        stableTimer = null;
      }
    };

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const stopPolling = () => {
      pollingActive = false;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (pollAbortController) {
        pollAbortController.abort();
        pollAbortController = null;
      }
    };

    const setCooldown = (delayMs: number) => {
      const target = Date.now() + delayMs;
      if (target > retryNotBeforeMs) {
        retryNotBeforeMs = target;
      }
    };

    const scheduleNextPoll = (delayOverrideMs?: number) => {
      if (closedByUnmount || wsOpen || !pollingActive || pollTimer !== null) return;
      const hiddenMultiplier = document.visibilityState === 'hidden' ? 2 : 1;
      const computedDelay =
        delayOverrideMs ??
        computePollDelayMs(pollFailures, Math.random, {
          healthyMs: FALLBACK_POLL_HEALTHY_MS,
          maxMs: FALLBACK_POLL_MAX_MS,
          retryAfterMs: lastRetryAfterMs,
          status: lastHttpStatus,
        }) * hiddenMultiplier;
      const cooldownRemaining = Math.max(0, retryNotBeforeMs - Date.now());
      const delayMs = Math.max(computedDelay, cooldownRemaining);
      pollTimer = window.setTimeout(() => {
        pollTimer = null;
        void runPollTick();
      }, delayMs);
    };

    const markPollError = (err: unknown) => {
      pollFailures += 1;
      if (err instanceof ApiError) {
        lastHttpStatus = err.status;
        lastRetryAfterMs = err.retryAfterMs;
        if (isTransientHttpStatus(err.status)) {
          const waitMs = computePollDelayMs(pollFailures, Math.random, {
            healthyMs: FALLBACK_POLL_HEALTHY_MS,
            maxMs: FALLBACK_POLL_MAX_MS,
            retryAfterMs: err.retryAfterMs,
            status: err.status,
          });
          setCooldown(waitMs);
          setConnectionState(pollFailures >= 2 ? 'unavailable' : 'reconnecting');
          return;
        }
      } else {
        lastHttpStatus = undefined;
        lastRetryAfterMs = null;
      }
      setConnectionState(pollFailures >= 3 ? 'unavailable' : 'reconnecting');
    };

    const runPollTick = async () => {
      if (closedByUnmount || wsOpen || !pollingActive || pollInFlight) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('reconnecting');
        scheduleNextPoll(FALLBACK_POLL_HEALTHY_MS);
        return;
      }
      if (Date.now() < retryNotBeforeMs) {
        scheduleNextPoll();
        return;
      }

      pollInFlight = true;
      pollCycle += 1;
      const controller = new AbortController();
      pollAbortController = controller;

      try {
        if (!matchLoadedRef.current) {
          const ok = await loadMatchData(activeMatchId);
          if (closedByUnmount) return;
          if (ok) {
            pollFailures = 0;
            lastRetryAfterMs = null;
            lastHttpStatus = undefined;
            if (!wsOpen) setConnectionState('reconnecting');
          } else {
            pollFailures += 1;
            if (!wsOpen) {
              setConnectionState(pollFailures >= 2 ? 'unavailable' : 'reconnecting');
            }
          }
          return;
        }

        const matchRes = await api.getMatch(activeMatchId, controller.signal);
        if (closedByUnmount) return;

        if (matchRes.match.cycleNumber !== cycleNumberRef.current) {
          cycleNumberRef.current = matchRes.match.cycleNumber;
          setCycleBalls(
            mergeChronologicalCycleBalls([], matchRes.match.recentBalls, matchRes.match.cycleNumber),
          );
        }

        let added = 0;
        const seqGap = matchRes.match.currentSeq - lastSeqRef.current;

        if (seqGap > 150) {
          added = mergeBalls(matchRes.match.recentBalls);
          if (matchRes.match.currentSeq > lastSeqRef.current) {
            lastSeqRef.current = matchRes.match.currentSeq;
          }
        } else if (seqGap > 0) {
          const ballsRes = await api.getBalls(activeMatchId, lastSeqRef.current, {
            limit: 100,
            cycle: matchRes.match.cycleNumber,
            signal: controller.signal,
          });
          if (closedByUnmount) return;
          added = mergeBalls(ballsRes.balls);
        }

        setMatch(matchRes.match);
        const savedAt = saveOfflineMatchDetail(matchRes.match);
        setLastUpdatedAt(savedAt ?? new Date().toISOString());
        lastDetailRefreshAtRef.current = Date.now();
        setOfflineSnapshot({ active: false, cachedAt: savedAt });
        setMatchesList((prev) =>
          prev.map((m) => (m.id === activeMatchId ? { ...m, ...matchRes.match } : m)),
        );
        setLoadError(null);
        pollFailures = 0;
        lastRetryAfterMs = null;
        lastHttpStatus = undefined;
        if (!wsOpen) {
          setConnectionState('polling');
        }

        if (added > 0 || pollCycle % 3 === 0) {
          const [lbRes, chatRes] = await Promise.all([
            api.getLeaderboard(activeMatchId).catch(() => null),
            api.getChat(activeMatchId).catch(() => null),
          ]);
          if (closedByUnmount) return;
          if (lbRes) {
            setLeaderboard(lbRes.leaderboard);
            if (userRef.current) {
              void api
                .getPredictions(activeMatchId)
                .then((res) => setPredictions(res.predictions))
                .catch(() => {});
            }
          }
          if (chatRes) {
            for (const msg of chatRes.messages) {
              mergeChat(msg);
            }
          }
        }
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        if (!aborted && !closedByUnmount && !wsOpen) {
          markPollError(err);
        }
      } finally {
        if (pollAbortController === controller) {
          pollAbortController = null;
        }
        pollInFlight = false;
        scheduleNextPoll();
      }
    };

    const startPolling = (immediate = true) => {
      if (closedByUnmount || wsOpen || pollingActive) return;
      pollingActive = true;
      if (immediate && Date.now() >= retryNotBeforeMs) {
        void runPollTick();
      } else {
        scheduleNextPoll();
      }
    };

    const scheduleReconnect = () => {
      if (closedByUnmount || reconnectTimer !== null) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      attempt += 1;
      const hiddenMultiplier = document.visibilityState === 'hidden' ? 2 : 1;
      const computedDelay =
        computeReconnectDelayMs(attempt, Math.random, {
          baseMs: WS_RECONNECT_BASE_MS,
          maxMs: WS_RECONNECT_MAX_MS,
          retryAfterMs: lastRetryAfterMs,
        }) * hiddenMultiplier;
      const cooldownRemaining = Math.max(0, retryNotBeforeMs - Date.now());
      const delayMs = Math.max(computedDelay, cooldownRemaining);
      if (attempt >= 3 || isTransientHttpStatus(lastHttpStatus)) {
        setConnectionState('unavailable');
      } else {
        setConnectionState('reconnecting');
      }
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delayMs);
    };

    const maybeRefreshDetailThrottled = (force = false) => {
      if (closedByUnmount || Date.now() < retryNotBeforeMs) return;
      const now = Date.now();
      if (!force && now - lastDetailRefreshAtRef.current < 15_000) return;
      lastDetailRefreshAtRef.current = now;
      void refreshMatchDetail();
    };

    const connect = () => {
      if (closedByUnmount) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('reconnecting');
        return;
      }
      if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
        return;
      }
      clearConnectStallTimer();
      clearStableTimer();
      clearReconnectTimer();
      setConnectionState(attempt >= 3 || isTransientHttpStatus(lastHttpStatus) ? 'unavailable' : 'reconnecting');

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeqRef.current;
      const wsUrl = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(
        activeMatchId,
      )}&since=${since}`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        startPolling(false);
        scheduleReconnect();
        return;
      }
      registerActiveMatchSocket(activeMatchId, ws);
      wsRef.current = ws;
      let handledClose = false;

      connectStallTimer = window.setTimeout(() => {
        if (!wsOpen && !closedByUnmount && wsRef.current === ws) {
          startPolling(true);
        }
      }, 4500);

      ws.onopen = () => {
        if (closedByUnmount || wsRef.current !== ws) {
          unregisterActiveMatchSocket(activeMatchId, ws);
          ws.close();
          return;
        }
        clearConnectStallTimer();
        wsOpen = true;
        stopPolling();
        setLoadError(null);
        setConnectionState('live');
        // Reset backoff counters ONLY after the connection remains stable for STABLE_CONNECTION_MS
        clearStableTimer();
        stableTimer = window.setTimeout(() => {
          stableTimer = null;
          if (!closedByUnmount && wsOpen && wsRef.current === ws) {
            attempt = 0;
            pollFailures = 0;
            retryNotBeforeMs = 0;
            lastRetryAfterMs = null;
            lastHttpStatus = undefined;
          }
        }, STABLE_CONNECTION_MS);
      };

      ws.onmessage = (event) => {
        if (closedByUnmount || wsRef.current !== ws) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'connected') {
          if (msg.latestSeq > lastSeqRef.current && msg.replayedCount === 0) {
            maybeRefreshDetailThrottled(true);
          }
          setConnectionState('live');
          return;
        }

        if (msg.type === 'ball') {
          mergeBall(msg.ball);
          const nowIso = new Date().toISOString();
          setLastUpdatedAt(nowIso);
          setOfflineSnapshot((prev) => (prev.active ? { active: false, cachedAt: nowIso } : prev));
          if (msg.match) {
            setMatch((prev) => {
              if (!prev) return null;
              return {
                ...prev,
                ...msg.match,
                battingCard: prev.battingCard,
                bowlingCard: prev.bowlingCard,
                inningsSummaries: prev.inningsSummaries,
                recentBalls: prev.recentBalls,
              };
            });
          }
          if (!msg.replayed) {
            const isMajorEvent =
              msg.ball.isWicket || msg.ball.ballInOver === 6 || msg.match?.status === 'innings_break';
            maybeRefreshDetailThrottled(isMajorEvent);
          }
          return;
        }

        if (msg.type === 'ball_commentary') {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq ? { ...b, aiCommentary: msg.aiCommentary } : b,
            ),
          );
          setCycleBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq ? { ...b, aiCommentary: msg.aiCommentary } : b,
            ),
          );
          return;
        }

        if (msg.type === 'chat') {
          mergeChat(msg.message);
          return;
        }

        if (msg.type === 'leaderboard') {
          setLeaderboard(msg.entries);
          if (userRef.current) {
            void api
              .getPredictions(activeMatchId)
              .then((res) => setPredictions(res.predictions))
              .catch(() => {});
          }
          return;
        }

        if (msg.type === 'innings_summary') {
          setMatch((prev) => {
            if (!prev) return null;
            if (prev.inningsSummaries.some((s) => s.id === msg.summary.id)) return prev;
            return {
              ...prev,
              inningsSummaries: [msg.summary, ...prev.inningsSummaries].slice(0, 6),
            };
          });
          return;
        }

        if (msg.type === 'match_update') {
          if (msg.match.cycleNumber !== cycleNumberRef.current) {
            cycleNumberRef.current = msg.match.cycleNumber;
            setCycleBalls(
              mergeChronologicalCycleBalls([], msg.match.recentBalls, msg.match.cycleNumber),
            );
          }
          setMatch(msg.match);
          const savedAt = saveOfflineMatchDetail(msg.match);
          setLastUpdatedAt(savedAt ?? new Date().toISOString());
          setOfflineSnapshot({ active: false, cachedAt: savedAt });
          setMatchesList((prev) =>
            prev.map((m) => (m.id === msg.match.id ? { ...m, ...msg.match } : m)),
          );
          return;
        }
      };

      const handleDisconnect = () => {
        if (handledClose) return;
        handledClose = true;
        clearConnectStallTimer();
        clearStableTimer();
        unregisterActiveMatchSocket(activeMatchId, ws);
        wsOpen = false;
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (closedByUnmount) return;
        // Start controlled fallback polling (never overlapping, respects cooldown) and schedule backoff reconnect
        startPolling(false);
        scheduleReconnect();
      };

      ws.onclose = handleDisconnect;
      ws.onerror = () => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        } else {
          handleDisconnect();
        }
      };
    };

    const handleOnline = () => {
      if (closedByUnmount || wsOpen) return;
      if (Date.now() < retryNotBeforeMs) return;
      clearReconnectTimer();
      stopPolling();
      connect();
    };

    const handleVisibilityChange = () => {
      if (closedByUnmount || wsOpen || document.visibilityState !== 'visible') return;
      if (Date.now() < retryNotBeforeMs) return;
      if (pollingActive && pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
        void runPollTick();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    connect();

    return () => {
      closedByUnmount = true;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearConnectStallTimer();
      clearStableTimer();
      clearReconnectTimer();
      stopPolling();
      const currentWs = wsRef.current;
      wsRef.current = null;
      if (currentWs) {
        unregisterActiveMatchSocket(activeMatchId, currentWs);
        currentWs.close();
      }
    };
  }, [
    initialLoaded,
    selectedMatchId,
    loadMatchData,
    mergeBall,
    mergeBalls,
    mergeChat,
    refreshMatchDetail,
  ]);

  const handleAuthenticated = (token: string, nextUser: PublicUser) => {
    setAuthToken(token);
    setUser(nextUser);
  };

  const handleSignOut = () => {
    setAuthToken(null);
    setUser(null);
    setPredictions([]);
    setSettingsModalOpen(false);
  };

  const handleCloseAuth = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsModalOpen(false);
  }, []);

  const handleAdminSimulate = async () => {
    if (!selectedMatchId) return;
    setSimulating(true);
    try {
      await api.simulateBall(selectedMatchId);
      await refreshMatchDetail();
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Unable to simulate delivery.');
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--kb-bg)] text-[var(--kb-text-body)] pb-20 lg:pb-10">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-[var(--kb-accent)] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <header className="sticky top-0 z-30 border-b border-[var(--kb-divider)] bg-[var(--kb-header-bg)] backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 md:gap-8 px-4 md:px-6">
          <a
            href="#main-content"
            onClick={(e) => {
              e.preventDefault();
              handleSelectTab('live');
            }}
            className="font-scoreboard text-2xl font-bold tracking-wide text-[var(--kb-text)] whitespace-nowrap shrink-0"
          >
            Krikbuzz Live
          </a>

          <nav
            aria-label="Primary sections"
            role="tablist"
            className="hidden lg:flex items-center gap-6"
          >
            {NAV_ITEMS.map(({ key, label }, idx) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  ref={(el) => {
                    primaryTabRefs.current[key] = el;
                  }}
                  id={`tab-${key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`tabpanel-${key}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => handleSelectTab(key)}
                  onKeyDown={(e) => handlePrimaryTabKeyDown(e, idx)}
                  className={`border-b-2 py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[var(--kb-accent)] text-[var(--kb-text)]'
                      : 'border-transparent text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] text-[var(--kb-text-body)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)] transition-colors shrink-0"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {user ? (
              <div className="flex items-center gap-2">
                <span className="hidden sm:inline max-w-[140px] truncate text-xs font-medium text-[var(--kb-text-body)]">
                  {user.name}
                  {user.role === 'admin' ? ' · Admin' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setSettingsModalOpen(true)}
                  aria-label="Account settings"
                  title="Account settings"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] text-[var(--kb-text-body)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)] transition-colors shrink-0"
                >
                  <Settings className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="min-h-[36px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 py-1.5 text-xs font-medium text-[var(--kb-text-body)] hover:bg-[var(--kb-surface-hover)] transition-colors whitespace-nowrap shrink-0"
                >
                  Sign out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[36px] rounded-lg bg-[var(--kb-accent)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--kb-accent-hover)] transition-colors whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-7xl space-y-6 px-4 pt-5 md:px-6 md:pt-6 outline-none"
      >
        {swUpdateReady && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--kb-accent)] bg-[var(--kb-surface)] px-4 py-3 text-sm text-[var(--kb-text)]"
          >
            <span>A new version of Krikbuzz Live is ready.</span>
            <button
              type="button"
              onClick={() => {
                setSwUpdateReady(false);
                void window.__krikbuzzUpdateSW?.(true);
              }}
              className="min-h-[34px] rounded-lg bg-[var(--kb-accent)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--kb-accent-hover)] transition-colors"
            >
              Update available — Reload
            </button>
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-4 py-3 text-sm text-[var(--kb-error-text)]"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadInitialData()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-surface)] px-3 text-xs font-medium text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        <MatchListStrip
          matches={matchesList}
          selectedMatchId={selectedMatchId}
          cricketStatus={cricketStatus}
          loading={loading}
          syncing={syncing}
          onSelectMatch={handleSelectMatch}
          onSync={() => void handleSyncMatches()}
        />

        {selectedMatchId && (
          <>
            <ScoreboardHeader
              match={match}
              loading={loading}
              connectionState={connectionState}
              user={user}
              simulating={simulating}
              onSimulate={() => void handleAdminSimulate()}
              offlineBanner={{
                offline: !isOnline || offlineSnapshot.active,
                cachedAt: offlineSnapshot.cachedAt,
              }}
              lastUpdatedAt={lastUpdatedAt}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <WicketAlertsControl
                user={user}
                offline={!isOnline}
                onOpenAuth={() => setAuthModalOpen(true)}
              />
            </div>

            <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
              <div
                id={`tabpanel-${activeTab}`}
                role="tabpanel"
                aria-labelledby={`tab-${activeTab}`}
                className="space-y-5 lg:col-span-8"
              >
                {activeTab === 'live' && (
                  <>
                    <MatchAnalyticsPanel match={match} balls={cycleBalls} loading={loading} />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        role="tablist"
                        aria-label="Live match views"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] p-1"
                      >
                        {LIVE_SUB_TABS.map(({ key, label, icon: Icon }, idx) => {
                          const active = liveSubTab === key;
                          return (
                            <button
                              key={key}
                              ref={(el) => {
                                liveSubTabRefs.current[key] = el;
                              }}
                              id={`live-subtab-${key}`}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              aria-controls={`live-panel-${key}`}
                              tabIndex={active ? 0 : -1}
                              onClick={() => handleSelectLiveSubTab(key)}
                              onKeyDown={(e) => handleLiveSubTabKeyDown(e, idx)}
                              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                active
                                  ? 'bg-[var(--kb-surface-2)] text-[var(--kb-text)] shadow-sm'
                                  : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                              }`}
                            >
                              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      id={`live-panel-${liveSubTab}`}
                      role="tabpanel"
                      aria-labelledby={`live-subtab-${liveSubTab}`}
                    >
                      {liveSubTab === 'commentary' && (
                        <CommentaryFeed balls={balls} loading={loading} />
                      )}
                      {liveSubTab === 'charts' && match && (
                        <MatchChartsPanel match={match} balls={cycleBalls} loading={loading} />
                      )}
                      {liveSubTab === 'timeline' && match && (
                        <MatchTimelinePanel match={match} balls={cycleBalls} loading={loading} />
                      )}
                    </div>
                  </>
                )}

                {activeTab === 'scorecard' && match && <ScorecardPanel match={match} />}

                {activeTab === 'predict' && match && (
                  <PredictionPanel
                    match={match}
                    user={user}
                    predictions={predictions}
                    loading={predictionsLoading}
                    onOpenAuth={() => setAuthModalOpen(true)}
                    onPredictionSaved={(pred) => setPredictions((prev) => [pred, ...prev])}
                  />
                )}

                {activeTab === 'chat' && (
                  <FanChatPanel
                    matchId={selectedMatchId}
                    messages={chatMessages}
                    user={user}
                    onOpenAuth={() => setAuthModalOpen(true)}
                    onMessageSent={mergeChat}
                  />
                )}

                {activeTab === 'ask' && <AskMatchPanel matchId={selectedMatchId} />}
              </div>

              <aside aria-label="Match sidebar" className="space-y-6 lg:col-span-4">
                {match && activeTab !== 'predict' && (
                  <PredictionPanel
                    match={match}
                    user={user}
                    predictions={predictions}
                    loading={predictionsLoading}
                    compact
                    onOpenAuth={() => setAuthModalOpen(true)}
                    onPredictionSaved={(pred) => setPredictions((prev) => [pred, ...prev])}
                  />
                )}
                <LeaderboardCard entries={leaderboard} currentUserId={user?.id} />
                {match && match.inningsSummaries.length > 0 && (
                  <InningsSummarySection summaries={match.inningsSummaries} compact />
                )}
              </aside>
            </div>
          </>
        )}
      </main>

      <nav
        aria-label="Mobile sections"
        className="fixed bottom-0 left-0 right-0 z-30 grid grid-cols-5 border-t border-[var(--kb-divider)] bg-[var(--kb-header-bg)] backdrop-blur-md lg:hidden"
      >
        {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => handleSelectTab(key)}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                active ? 'text-[var(--kb-accent-text)]' : 'text-[var(--kb-text-muted)]'
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <AuthModal
        open={authModalOpen}
        onClose={handleCloseAuth}
        onAuthenticated={handleAuthenticated}
      />

      <AccountSettingsModal
        open={settingsModalOpen}
        user={user}
        onClose={handleCloseSettings}
        onPasswordChanged={handleAuthenticated}
      />
    </div>
  );
}

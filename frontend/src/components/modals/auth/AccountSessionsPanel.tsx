import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Laptop, Loader2, LogOut, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { getSessions, revokeOtherSessions, revokeSession } from '@/api/auth';
import { t as translateGlobal, useI18n } from '@/i18n';
import { useModalStore } from '@/store/useModalStore';
import type { UserSessionItem } from '@/types';
import { formatDateTime } from '../ModalShell';

export interface AccountSessionsPanelProps {
  onError?: (msg: string | null) => void;
  onSuccess?: (msg: string | null) => void;
  onClearMessages?: () => void;
}

function isMobileDeviceLabel(label: string, ua: string): boolean {
  return /iphone|ipad|android|mobile|ios|phone/i.test(`${label} ${ua}`);
}

function parseSessionTimestamp(raw?: string | null): number {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export const AccountSessionsPanel: React.FC<AccountSessionsPanelProps> = ({
  onError,
  onSuccess,
  onClearMessages,
}) => {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<UserSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const busyRef = useRef(false);
  const onErrorRef = useRef(onError);
  const onSuccessRef = useRef(onSuccess);
  const onClearMessagesRef = useRef(onClearMessages);
  onErrorRef.current = onError;
  onSuccessRef.current = onSuccess;
  onClearMessagesRef.current = onClearMessages;

  const isBusy = loading || revokingId !== null || revokingOthers;
  busyRef.current = isBusy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const loadSessions = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const res = await getSessions();
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      const sorted = [...(res.items ?? [])].sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return parseSessionTimestamp(b.lastSeenAt) - parseSessionTimestamp(a.lastSeenAt);
      });
      setSessions(sorted);
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      onErrorRef.current?.(
        err instanceof Error && err.message
          ? err.message
          : translateGlobal('auth.sessions.loadFailed'),
      );
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRefresh = () => {
    if (isBusy) return;
    onClearMessagesRef.current?.();
    void loadSessions();
  };

  const handleRevokeOne = async (session: UserSessionItem) => {
    if (session.isCurrent || isBusy) return;
    const seq = ++requestSeqRef.current;
    onClearMessagesRef.current?.();
    setRevokingId(session.id);
    try {
      await revokeSession(session.id);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      onSuccessRef.current?.(translateGlobal('auth.sessions.revokedSuccess'));
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      onErrorRef.current?.(
        err instanceof Error && err.message
          ? err.message
          : translateGlobal('auth.sessions.loadFailed'),
      );
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setRevokingId(null);
      }
    }
  };

  const executeRevokeOthers = useCallback(async () => {
    if (!mountedRef.current || busyRef.current) return;
    const seq = ++requestSeqRef.current;
    onClearMessagesRef.current?.();
    setRevokingOthers(true);
    try {
      const res = await revokeOtherSessions();
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setSessions((prev) => prev.filter((item) => item.isCurrent));
      if (res.revokedCount > 0) {
        onSuccessRef.current?.(
          translateGlobal('auth.sessions.revokedOthersSuccess', { count: res.revokedCount }),
        );
      } else {
        onSuccessRef.current?.(translateGlobal('auth.sessions.revokedOthersNone'));
      }
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      onErrorRef.current?.(
        err instanceof Error && err.message
          ? err.message
          : translateGlobal('auth.sessions.loadFailed'),
      );
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setRevokingOthers(false);
      }
    }
  }, []);

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  const handleRevokeOthersClick = () => {
    if (isBusy || otherSessionsCount === 0) return;
    useModalStore.getState().openConfirmDialog({
      title: t('confirm.revokeOtherSessionsTitle'),
      description: t('confirm.revokeOtherSessionsDesc', { count: otherSessionsCount }),
      confirmLabel: t('confirm.revokeOtherSessionsBtn'),
      cancelLabel: t('common.cancel'),
      danger: true,
      onConfirm: () => {
        void executeRevokeOthers();
      },
    });
  };

  return (
    <div className="space-y-3">
      <div className="bg-mac p-3.5 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-[var(--mac-text-primary)]">
              {t('auth.sessions.title')}
            </h3>
            <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-relaxed">
              {t('auth.sessions.desc')}
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleRefresh}
            title={t('common.refresh')}
            aria-label={t('common.refresh')}
            className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {loading && sessions.length === 0 ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
            <span>{t('common.loading')}</span>
          </div>
        ) : sessions.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--mac-text-secondary)]">
            {t('auth.sessions.empty')}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--mac-divider)]">
            {sessions.map((session) => {
              const DeviceIcon = isMobileDeviceLabel(session.deviceLabel, session.userAgent)
                ? Smartphone
                : Laptop;
              const isRevokingThis = revokingId === session.id;
              return (
                <li
                  key={session.id}
                  data-session-id={session.id}
                  className="py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        session.isCurrent
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-black/6 dark:bg-white/10 text-[var(--mac-text-secondary)]'
                      }`}
                    >
                      <DeviceIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-[var(--mac-text-primary)] truncate max-w-[200px]">
                          {session.deviceLabel || session.userAgent || 'WebDesk Client'}
                        </span>
                        {session.isCurrent && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                            <ShieldCheck className="w-3 h-3" />
                            {t('auth.sessions.currentDevice')}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        {session.ipPrefix && (
                          <span className="font-mono">
                            {t('auth.sessions.ipPrefix')}: {session.ipPrefix}
                          </span>
                        )}
                        <span>
                          {t('auth.sessions.lastActive')}: {formatDateTime(session.lastSeenAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {!session.isCurrent && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRevokeOne(session)}
                      className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300 hover:bg-red-500/18 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isRevokingThis ? t('auth.sessions.revoking') : t('auth.sessions.revoke')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <button
        type="button"
        disabled={isBusy || otherSessionsCount === 0}
        onClick={handleRevokeOthersClick}
        className="w-full py-2.5 rounded-xl text-xs font-medium border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/18 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {revokingOthers ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <LogOut className="w-3.5 h-3.5" />
        )}
        <span>
          {revokingOthers
            ? t('auth.sessions.revokingOthers')
            : otherSessionsCount === 0
              ? t('auth.sessions.noOtherDevices')
              : t('auth.sessions.revokeOthers')}
        </span>
      </button>
    </div>
  );
};

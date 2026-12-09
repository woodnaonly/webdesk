import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Eye } from 'lucide-react';
import type { AdminAuditLogItem } from '@webdesk/shared';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { DetailDrawer } from '../components/ui/DetailDrawer.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { JsonViewer } from '../components/ui/JsonViewer.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import { formatDateTime } from '../utils/formatters.ts';

const TARGET_TYPE_OPTIONS = [
  'user',
  'session',
  'invite',
  'directory_category',
  'directory_link',
  'wallpaper',
  'upload',
  'share',
  'cache',
  'system_settings',
  'database',
] as const;

export const AuditLogPage: React.FC = () => {
  const { t } = useAdminI18n();
  const [rows, setRows] = useState<AdminAuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [actionInput, setActionInput] = useState('');
  const [appliedAction, setAppliedAction] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [appliedActor, setAppliedActor] = useState('');
  const [targetType, setTargetType] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedLog, setSelectedLog] = useState<AdminAuditLogItem | null>(null);
  const { copied, copy } = useCopyToClipboard();

  const loadLogs = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await adminApi.listAuditLogs(
          {
            page,
            pageSize,
            action: appliedAction || undefined,
            actor: appliedActor || undefined,
            targetType: targetType || undefined,
          },
          signal,
        );
        setRows(res.items);
        setTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [page, appliedAction, appliedActor, targetType],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadLogs(controller.signal);
    return () => controller.abort();
  }, [loadLogs]);

  const applySearch = () => {
    setAppliedAction(actionInput.trim());
    setAppliedActor(actorInput.trim());
    setPage(1);
  };

  const columns: DataTableColumn<AdminAuditLogItem>[] = [
    {
      key: 'createdAt',
      header: t('audit.col.time'),
      render: (item) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(item.createdAt)}
        </span>
      ),
    },
    {
      key: 'actor',
      header: t('audit.col.actor'),
      render: (item) => <span className="font-semibold">@{item.actorUsername}</span>,
    },
    {
      key: 'action',
      header: t('audit.col.action'),
      render: (item) => {
        const isDanger = /delete|disable|revoke|clear|reset/i.test(item.action);
        return (
          <StatusBadge tone={isDanger ? 'warning' : 'info'}>
            <span className="font-mono">{item.action}</span>
          </StatusBadge>
        );
      },
    },
    {
      key: 'target',
      header: t('audit.col.target'),
      render: (item) => (
        <div className="min-w-0 max-w-[220px]">
          <span className="font-mono text-[11px]">{item.targetType}</span>
          {item.targetId && (
            <span className="font-mono text-[10px] text-[var(--mac-text-secondary)] ml-1.5 break-all">
              #{item.targetId}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'ip',
      header: t('audit.col.ip'),
      render: (item) => <span className="font-mono text-[11px]">{item.clientIp || '—'}</span>,
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (item) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedLog(item);
          }}
          title={t('app.view')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <FilterBar
        searchValue={actionInput}
        onSearchChange={(val) => {
          setActionInput(val);
          if (!val) {
            setAppliedAction('');
            setPage(1);
          }
        }}
        onSearchSubmit={applySearch}
        searchPlaceholder={t('audit.filterAction')}
        onRefresh={() => void loadLogs()}
        refreshing={loading}
        filters={
          <>
            <input
              type="text"
              value={actorInput}
              onChange={(e) => setActorInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applySearch();
              }}
              placeholder={t('audit.filterActor')}
              aria-label={t('audit.filterActor')}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs w-40"
            />
            <select
              aria-label={t('audit.filterTargetType')}
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value);
                setPage(1);
              }}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="">{`${t('audit.filterTargetType')}: ${t('app.all')}`}</option>
              {TARGET_TYPE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={applySearch}
              className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
            >
              {t('app.search')}
            </button>
          </>
        }
      />

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        onRowClick={(r) => setSelectedLog(r)}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        renderMobileCard={(item) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs font-semibold">@{item.actorUsername}</div>
                <StatusBadge tone="info">
                  <span className="font-mono">{item.action}</span>
                </StatusBadge>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(item)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--p-c)]/12 text-[var(--p-c)] cursor-pointer"
              >
                {t('app.view')}
              </button>
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] flex flex-wrap gap-x-3 gap-y-0.5">
              <span className="font-mono">
                {item.targetType}
                {item.targetId ? `#${item.targetId}` : ''}
              </span>
              <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
            </div>
          </div>
        )}
      />

      <DetailDrawer
        open={selectedLog !== null}
        onClose={() => setSelectedLog(null)}
        title={t('audit.detailTitle')}
        subtitle={
          selectedLog
            ? `${selectedLog.action} · ${formatDateTime(selectedLog.createdAt)}`
            : undefined
        }
      >
        {selectedLog && (
          <div className="space-y-4">
            <div className="admin-card p-4 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
                {t('audit.detailMeta')}
              </div>
              <dl className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('audit.col.actor')}
                  </dt>
                  <dd className="mt-0.5 font-semibold">@{selectedLog.actorUsername}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('audit.col.ip')}
                  </dt>
                  <dd className="mt-0.5 font-mono">{selectedLog.clientIp || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('audit.col.target')}
                  </dt>
                  <dd className="mt-0.5 font-mono break-all">
                    {selectedLog.targetType}
                    {selectedLog.targetId ? ` / ${selectedLog.targetId}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('audit.col.time')}
                  </dt>
                  <dd className="mt-0.5 tabular-nums">{formatDateTime(selectedLog.createdAt)}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('audit.detailRequestId')}
                  </dt>
                  <dd className="mt-0.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-2.5 py-1.5">
                    <span className="font-mono text-[11px] break-all">
                      {selectedLog.requestId || '—'}
                    </span>
                    {selectedLog.requestId && (
                      <button
                        type="button"
                        onClick={() => void copy(selectedLog.requestId ?? '')}
                        aria-label={t('app.copy')}
                        className="p-1 rounded text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                      >
                        {copied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </dd>
                </div>
              </dl>
            </div>

            <JsonViewer rawJson={selectedLog.detailJson} title={t('audit.detailPayload')} />
          </div>
        )}
      </DetailDrawer>
    </div>
  );
};

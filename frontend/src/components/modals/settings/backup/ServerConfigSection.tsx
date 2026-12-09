import { DEFAULT_OFFICIAL_SERVER_URL } from '@webdesk/shared';
import { AlertTriangle, Check, Loader2, Server, Wifi } from 'lucide-react';
import type React from 'react';
import { useServerEndpointForm } from '@/hooks/useServerEndpointForm';
import { useAuthStore } from '@/store/useAuthStore';
import { getServerBaseUrl } from '@/utils/extensionBridge';

export interface ServerConfigSectionProps {
  inExtension: boolean;
}

export const ServerConfigSection: React.FC<ServerConfigSectionProps> = ({ inExtension }) => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const {
    serverInput: serverUrlInput,
    insecureHttpConfirmed,
    testing: testingServer,
    saving: savingServer,
    testResult: serverTestResult,
    noticeMsg: serverSavedMsg,
    errorMsg: serverErrorMsg,
    requiresInsecureHttpConfirm,
    canSave,
    setServerInputValue,
    setInsecureHttpConfirmedValue,
    handleTestConnection: handleTestServerUrl,
    handleSaveServer: handleSaveServerUrl,
    handleResetDefault: handleResetServerUrl,
  } = useServerEndpointForm({
    inExtension,
    initialServerUrl: getServerBaseUrl(),
    subscribeExtensionStorage: true,
    testFailureTarget: 'errorMsg',
    clearTestResultOnAction: true,
    getIsWebCookieAuthenticated: () => isAuthenticated,
    onSwitched: (switched) => {
      if (switched.originChanged && isAuthenticated) {
        void useAuthStore.getState().refreshAuth();
      }
    },
    formatSaveNotice: (switched) => {
      if (switched.originChanged && isAuthenticated) {
        return `已切换后端地址为 ${switched.persistedUrl || '当前站点同源 API'}，原服务器会话已安全退出${
          inExtension ? '并回收旧自定义域名权限' : ''
        }，请重新登录`;
      }
      return switched.persistedUrl
        ? `已保存后端地址：${switched.persistedUrl}`
        : '已恢复使用当前站点同源 API';
    },
    formatResetNotice: (switched) => {
      if (switched.originChanged && isAuthenticated) {
        return inExtension
          ? `已恢复默认地址：${DEFAULT_OFFICIAL_SERVER_URL}，原服务器会话已安全退出并回收旧自定义域名权限`
          : '已恢复默认同源地址，原自定义服务器会话已安全退出';
      }
      return inExtension ? `已恢复默认地址：${DEFAULT_OFFICIAL_SERVER_URL}` : '已恢复默认同源地址';
    },
  });

  return (
    <div className="space-y-1.5">
      <div className="px-1 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wide text-[var(--mac-text-secondary)] uppercase">
          后端服务器地址
        </span>
        {inExtension && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--p-c)]/15 text-[var(--p-c)]">
            浏览器扩展模式
          </span>
        )}
      </div>
      <div className={`bg-mac p-4 space-y-3 ${inExtension ? 'ring-1 ring-[var(--p-c)]/40' : ''}`}>
        <div className="flex items-start gap-2.5">
          <Server className="w-4 h-4 text-[var(--p-c)] shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
              WebDesk Rust 云后端地址
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              {inExtension
                ? `扩展模式默认连接 ${DEFAULT_OFFICIAL_SERVER_URL}，也可指向任意自托管 HTTPS 域名。`
                : '默认留空使用当前站点同源接口；若需连接独立的自托管 Rust 服务可在此覆盖。'}
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={serverUrlInput}
            onChange={(e) => setServerInputValue(e.target.value)}
            placeholder={
              inExtension
                ? DEFAULT_OFFICIAL_SERVER_URL
                : '留空使用当前站点（如 http://127.0.0.1:3000）'
            }
            className="flex-1 px-3 py-2 text-xs font-mono rounded-lg bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={testingServer || savingServer}
              onClick={() => void handleTestServerUrl()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
            >
              {testingServer ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              测试连接
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={() => void handleSaveServerUrl()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {savingServer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存
            </button>
            <button
              type="button"
              disabled={savingServer}
              onClick={() => void handleResetServerUrl()}
              className="px-2.5 py-2 rounded-lg text-xs font-medium bg-black/6 dark:bg-white/10 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
            >
              恢复默认
            </button>
          </div>
        </div>

        {requiresInsecureHttpConfirm && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/35 space-y-2 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-300 mt-0.5" />
              <div className="space-y-1 leading-relaxed">
                <div className="font-semibold">
                  安全风险警告：检测到非本机回环的明文 HTTP 服务器地址
                </div>
                <div className="text-[11px] opacity-90">
                  在局域网或公网通过明文 <code className="font-mono">http://</code>{' '}
                  通信会暴露账号登录凭证与桌面数据，强烈建议改用 HTTPS 加密传输。
                </div>
              </div>
            </div>
            <label className="pt-0.5 flex items-center gap-2 cursor-pointer select-none text-[11px] font-semibold text-[var(--mac-text-primary)]">
              <input
                type="checkbox"
                checked={insecureHttpConfirmed}
                onChange={(e) => setInsecureHttpConfirmedValue(e.target.checked)}
                className="rounded accent-amber-500 cursor-pointer"
              />
              <span>我知晓明文 HTTP 会暴露登录凭证与桌面数据的风险</span>
            </label>
          </div>
        )}

        {serverTestResult && (
          <div
            className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-2 ${
              serverTestResult.ok
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                serverTestResult.ok ? 'bg-emerald-500' : 'bg-red-500'
              }`}
            />
            <span>
              {serverTestResult.ok
                ? `连接正常 · 延迟 ${serverTestResult.latencyMs}ms${
                    serverTestResult.version ? ` · 服务端 v${serverTestResult.version}` : ''
                  }`
                : serverTestResult.error || '无法连接到后端服务器'}
            </span>
          </div>
        )}

        {serverErrorMsg && (
          <div className="px-3 py-2 rounded-lg text-xs font-medium bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{serverErrorMsg}</span>
          </div>
        )}

        {serverSavedMsg && (
          <div className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{serverSavedMsg}</span>
          </div>
        )}
      </div>
    </div>
  );
};

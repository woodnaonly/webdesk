import type React from 'react';
import { useId } from 'react';
import { RotateCcw, Check } from 'lucide-react';
import type { ConfigFieldSchema } from '@/registry/widgetRegistry';
import { MacColorPicker, MacSlider, MacSwitch } from './ModalShell';

const SCHEMA_COLOR_SWATCHES: readonly string[] = [
  '#0ea5e9',
  '#1890ff',
  '#6366f1',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#10b981',
  '#14b8a6',
  '#334155',
  '#0f172a',
];

export interface SchemaConfigFormProps {
  schema: readonly ConfigFieldSchema[];
  values: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  onResetDefaults?: () => void;
  title?: string;
  emptyText?: string;
  className?: string;
}

function isFieldModified(current: unknown, defaultValue: unknown): boolean {
  if (current === undefined) return false;
  if (Array.isArray(current) && Array.isArray(defaultValue)) {
    if (current.length !== defaultValue.length) return true;
    return current.some((v, idx) => v !== defaultValue[idx]);
  }
  return current !== defaultValue;
}

export const SchemaConfigForm: React.FC<SchemaConfigFormProps> = ({
  schema,
  values,
  onChange,
  onResetDefaults,
  title,
  emptyText = '该组件暂无独立配置项',
  className = '',
}) => {
  const formIdPrefix = useId();

  if (schema.length === 0) {
    return (
      <div
        className={`rounded-xl bg-mac p-6 text-center text-xs text-[var(--mac-text-secondary)] ${className}`}
      >
        {emptyText}
      </div>
    );
  }

  const hasAnyModified = schema.some((field) =>
    isFieldModified(values[field.key], field.defaultValue),
  );

  const handleResetAll = () => {
    if (onResetDefaults) {
      onResetDefaults();
      return;
    }
    const defaultsPatch: Record<string, unknown> = {};
    for (const field of schema) {
      defaultsPatch[field.key] = Array.isArray(field.defaultValue)
        ? [...field.defaultValue]
        : field.defaultValue;
    }
    onChange(defaultsPatch);
  };

  const renderFieldControl = (field: ConfigFieldSchema) => {
    const rawValue = values[field.key] !== undefined ? values[field.key] : field.defaultValue;
    const controlId = `${formIdPrefix}-${field.key}`;

    switch (field.type) {
      case 'boolean': {
        const checked = Boolean(rawValue);
        return (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                {field.label}
              </div>
              {field.description && (
                <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
                  {field.description}
                </div>
              )}
            </div>
            <MacSwitch
              checked={checked}
              onChange={(next) => onChange({ [field.key]: next })}
              ariaLabel={field.label}
            />
          </div>
        );
      }

      case 'text': {
        const textVal = typeof rawValue === 'string' ? rawValue : String(rawValue ?? '');
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={controlId}
                className="text-xs font-medium text-[var(--mac-text-primary)]"
              >
                {field.label}
              </label>
              {isFieldModified(values[field.key], field.defaultValue) && (
                <button
                  type="button"
                  onClick={() => onChange({ [field.key]: field.defaultValue ?? '' })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>
            <input
              id={controlId}
              type="text"
              value={textVal}
              placeholder={field.placeholder}
              onChange={(e) => onChange({ [field.key]: e.target.value })}
              className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      case 'number': {
        const fallbackNum = typeof field.defaultValue === 'number' ? field.defaultValue : 0;
        const numVal =
          typeof rawValue === 'number' && Number.isFinite(rawValue)
            ? rawValue
            : Number.isFinite(Number(rawValue))
              ? Number(rawValue)
              : fallbackNum;
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        const step = field.step ?? 1;
        const isRatioSlider = min >= 0 && max <= 1 && step < 1;

        const useSlider = field.min !== undefined && field.max !== undefined;

        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              {useSlider ? (
                <span className="text-xs font-medium text-[var(--mac-text-primary)]">
                  {field.label}
                </span>
              ) : (
                <label
                  htmlFor={controlId}
                  className="text-xs font-medium text-[var(--mac-text-primary)]"
                >
                  {field.label}
                </label>
              )}
              {isFieldModified(values[field.key], field.defaultValue) && (
                <button
                  type="button"
                  onClick={() => onChange({ [field.key]: fallbackNum })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>
            {useSlider ? (
              <MacSlider
                value={numVal}
                min={min}
                max={max}
                step={step}
                ariaLabel={field.label}
                formatValue={
                  isRatioSlider
                    ? (v) => `${Math.round(v * 100)}%`
                    : (v) => (Number.isInteger(step) ? `${Math.round(v)}` : v.toFixed(2))
                }
                onChange={(next) => onChange({ [field.key]: next })}
              />
            ) : (
              <input
                id={controlId}
                type="number"
                value={numVal}
                min={field.min}
                max={field.max}
                step={step}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed)) {
                    onChange({ [field.key]: parsed });
                  }
                }}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
            )}
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      case 'select': {
        const options = field.options ?? [];
        const currentVal = rawValue ?? field.defaultValue ?? '';
        const useSegmentedPills =
          options.length > 0 &&
          options.length <= 3 &&
          options.every((opt) => opt.label.length <= 8);

        return (
          <div className="space-y-1.5">
            {useSegmentedPills ? (
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                {field.label}
              </span>
            ) : (
              <label
                htmlFor={controlId}
                className="block text-xs font-medium text-[var(--mac-text-primary)]"
              >
                {field.label}
              </label>
            )}
            {useSegmentedPills ? (
              <div role="group" aria-label={field.label} className="grid grid-cols-3 gap-1.5">
                {options.map((opt) => {
                  const active = String(currentVal) === String(opt.value);
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => onChange({ [field.key]: opt.value })}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer truncate ${
                        active
                          ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                          : 'bg-white/75 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <select
                id={controlId}
                value={String(currentVal)}
                onChange={(e) => {
                  const matched = options.find((o) => String(o.value) === e.target.value);
                  onChange({ [field.key]: matched ? matched.value : e.target.value });
                }}
                className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/85 dark:bg-slate-800/90 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 cursor-pointer"
              >
                {options.map((opt) => (
                  <option key={String(opt.value)} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      case 'multiselect': {
        const options = field.options ?? [];
        const selectedArr: Array<string | number> = Array.isArray(rawValue)
          ? (rawValue as Array<string | number>)
          : Array.isArray(field.defaultValue)
            ? (field.defaultValue as Array<string | number>)
            : [];
        const selectedSet = new Set(selectedArr.map(String));

        const toggleOption = (val: string | number) => {
          const strVal = String(val);
          let next: Array<string | number>;
          if (selectedSet.has(strVal)) {
            if (selectedArr.length <= 1) {
              // Keep at least one item selected to prevent empty multi-source widgets
              return;
            }
            next = selectedArr.filter((item) => String(item) !== strVal);
          } else {
            next = [...selectedArr, val];
          }
          onChange({ [field.key]: next });
        };

        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--mac-text-primary)]">
                {field.label}
              </span>
              <span className="text-[11px] text-[var(--mac-text-secondary)]">
                已选 {selectedArr.length} 项
              </span>
            </div>
            <div role="group" aria-label={field.label} className="flex flex-wrap gap-1.5">
              {options.map((opt) => {
                const active = selectedSet.has(String(opt.value));
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    onClick={() => toggleOption(opt.value)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-all cursor-pointer ${
                      active
                        ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                        : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                    }`}
                  >
                    {active && <Check className="w-3 h-3 stroke-[2.5]" />}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      case 'color': {
        const colorVal = typeof rawValue === 'string' ? rawValue : '';
        const allowsEmpty = field.defaultValue === '' || field.defaultValue === undefined;
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--mac-text-primary)]">
                {field.label}
              </span>
              {allowsEmpty && colorVal && (
                <button
                  type="button"
                  onClick={() => onChange({ [field.key]: '' })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  跟随系统主题
                </button>
              )}
            </div>
            <MacColorPicker
              value={colorVal}
              swatches={SCHEMA_COLOR_SWATCHES}
              ariaLabel={field.label}
              onChange={(color) => onChange({ [field.key]: color })}
            />
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      case 'date': {
        const dateVal = typeof rawValue === 'string' ? rawValue : String(field.defaultValue ?? '');
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={controlId}
                className="text-xs font-medium text-[var(--mac-text-primary)]"
              >
                {field.label}
              </label>
              {isFieldModified(values[field.key], field.defaultValue) && (
                <button
                  type="button"
                  onClick={() => onChange({ [field.key]: field.defaultValue ?? '' })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>
            <input
              id={controlId}
              type="date"
              value={dateVal}
              onChange={(e) => onChange({ [field.key]: e.target.value })}
              className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
            {field.description && (
              <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
                {field.description}
              </div>
            )}
          </div>
        );
      }

      default:
        return null;
    }
  };

  return (
    <div className={`space-y-2.5 ${className}`}>
      {(title || hasAnyModified) && (
        <div className="flex items-center justify-between px-0.5">
          {title ? (
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
              {title}
            </span>
          ) : (
            <span />
          )}
          {hasAnyModified && (
            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--p-c)] hover:underline cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              恢复默认
            </button>
          )}
        </div>
      )}

      <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">
        {schema.map((field) => (
          <div key={field.key} className="px-3.5 py-3">
            {renderFieldControl(field)}
          </div>
        ))}
      </div>
    </div>
  );
};

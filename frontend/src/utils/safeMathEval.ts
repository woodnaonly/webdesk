/**
 * Pure recursive-descent arithmetic evaluator and lightweight unit converter.
 * Strictly MV3 CSP compliant: zero `eval`, zero `new Function`, bounded input & depth.
 */

export interface SafeMathEvalResult {
  kind: 'math' | 'unit';
  expression: string;
  value: number;
  formatted: string;
  copyText: string;
  unitLabel?: string;
}

const MAX_EXPR_LENGTH = 120;
const MAX_PARSE_DEPTH = 32;
const MAX_ABS_VALUE = 1e15;

type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '%' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function normalizeMathChars(input: string): string {
  return input
    .trim()
    .replace(/[＋]/g, '+')
    .replace(/[－−–—]/g, '-')
    .replace(/[×✕✖＊]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[％]/g, '%')
    .replace(/＝\s*$/, '')
    .replace(/=\s*$/, '')
    .trim();
}

export function formatMathNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  const normalized = Object.is(value, -0) ? 0 : value;
  if (Math.abs(normalized) < 1e-12) return '0';
  const precise = Number(normalized.toPrecision(12));
  if (Number.isInteger(precise) && Math.abs(precise) < 1e15) {
    return String(precise);
  }
  return String(precise);
}

function tokenizeArithmetic(expr: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }

    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let dotCount = 0;
      while (i < expr.length) {
        const c = expr[i];
        if (c >= '0' && c <= '9') {
          i += 1;
        } else if (c === '.') {
          dotCount += 1;
          if (dotCount > 1) return null;
          i += 1;
        } else {
          break;
        }
      }
      const raw = expr.slice(start, i);
      if (raw === '.') return null;
      const num = Number(raw);
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: 'num', value: num });
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    return null;
  }

  return tokens;
}

function parseAndEvaluateTokens(tokens: Token[]): number | null {
  let pos = 0;
  let binaryOpsCount = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const parseExpression = (depth: number): number | null => {
    if (depth > MAX_PARSE_DEPTH) return null;
    let left = parseTerm(depth + 1);
    if (left === null) return null;

    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
        consume();
        binaryOpsCount += 1;
        const right = parseTerm(depth + 1);
        if (right === null) return null;
        left = next.value === '+' ? left + right : left - right;
        if (!Number.isFinite(left) || Math.abs(left) > MAX_ABS_VALUE) return null;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (depth: number): number | null => {
    if (depth > MAX_PARSE_DEPTH) return null;
    let left = parsePower(depth + 1);
    if (left === null) return null;

    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '*' || next.value === '/' || next.value === '%')) {
        consume();
        binaryOpsCount += 1;
        const right = parsePower(depth + 1);
        if (right === null) return null;
        if (next.value === '*') {
          left = left * right;
        } else if (next.value === '/') {
          if (right === 0) return null;
          left = left / right;
        } else {
          if (right === 0) return null;
          left = left % right;
        }
        if (!Number.isFinite(left) || Math.abs(left) > MAX_ABS_VALUE) return null;
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (depth: number): number | null => {
    if (depth > MAX_PARSE_DEPTH) return null;
    const base = parseUnary(depth + 1);
    if (base === null) return null;

    const next = peek();
    if (next?.type === 'op' && next.value === '^') {
      consume();
      binaryOpsCount += 1;
      const exponent = parsePower(depth + 1);
      if (exponent === null || Math.abs(exponent) > 1000) return null;
      const result = base ** exponent;
      if (!Number.isFinite(result) || Math.abs(result) > MAX_ABS_VALUE) return null;
      return result;
    }
    return base;
  };

  const parseUnary = (depth: number): number | null => {
    if (depth > MAX_PARSE_DEPTH) return null;
    const next = peek();
    if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
      consume();
      const operand = parseUnary(depth + 1);
      if (operand === null) return null;
      return next.value === '-' ? -operand : operand;
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): number | null => {
    if (depth > MAX_PARSE_DEPTH) return null;
    const next = peek();
    if (!next) return null;

    if (next.type === 'num') {
      consume();
      return next.value;
    }
    if (next.type === 'lparen') {
      consume();
      const val = parseExpression(depth + 1);
      if (val === null) return null;
      const closing = consume();
      if (closing?.type !== 'rparen') return null;
      return val;
    }
    return null;
  };

  const value = parseExpression(0);
  if (value === null || pos !== tokens.length) return null;
  // Require at least one binary operation so plain numbers like "2026" or "-42" are not hijacked
  if (binaryOpsCount === 0) return null;
  return value;
}

type LinearUnitGroup = 'length' | 'css' | 'data' | 'mass' | 'time';

interface LinearUnitSpec {
  group: LinearUnitGroup;
  factorToBase: number;
  label: string;
}

const LINEAR_UNITS: Record<string, LinearUnitSpec> = {
  // Length (base: meter)
  mm: { group: 'length', factorToBase: 0.001, label: 'mm' },
  cm: { group: 'length', factorToBase: 0.01, label: 'cm' },
  m: { group: 'length', factorToBase: 1, label: 'm' },
  km: { group: 'length', factorToBase: 1000, label: 'km' },
  in: { group: 'length', factorToBase: 0.0254, label: 'in' },
  inch: { group: 'length', factorToBase: 0.0254, label: 'in' },
  ft: { group: 'length', factorToBase: 0.3048, label: 'ft' },
  yd: { group: 'length', factorToBase: 0.9144, label: 'yd' },
  mi: { group: 'length', factorToBase: 1609.344, label: 'mi' },
  mile: { group: 'length', factorToBase: 1609.344, label: 'mi' },

  // CSS (base: px, 1rem = 16px)
  px: { group: 'css', factorToBase: 1, label: 'px' },
  rem: { group: 'css', factorToBase: 16, label: 'rem' },
  em: { group: 'css', factorToBase: 16, label: 'em' },
  pt: { group: 'css', factorToBase: 4 / 3, label: 'pt' },

  // Digital storage (base: byte, 1024-based)
  b: { group: 'data', factorToBase: 1, label: 'B' },
  byte: { group: 'data', factorToBase: 1, label: 'B' },
  kb: { group: 'data', factorToBase: 1024, label: 'KB' },
  mb: { group: 'data', factorToBase: 1024 ** 2, label: 'MB' },
  gb: { group: 'data', factorToBase: 1024 ** 3, label: 'GB' },
  tb: { group: 'data', factorToBase: 1024 ** 4, label: 'TB' },

  // Mass (base: gram)
  mg: { group: 'mass', factorToBase: 0.001, label: 'mg' },
  g: { group: 'mass', factorToBase: 1, label: 'g' },
  kg: { group: 'mass', factorToBase: 1000, label: 'kg' },
  oz: { group: 'mass', factorToBase: 28.349523125, label: 'oz' },
  lb: { group: 'mass', factorToBase: 453.59237, label: 'lb' },
  lbs: { group: 'mass', factorToBase: 453.59237, label: 'lb' },

  // Time (base: second)
  ms: { group: 'time', factorToBase: 0.001, label: 'ms' },
  s: { group: 'time', factorToBase: 1, label: 's' },
  sec: { group: 'time', factorToBase: 1, label: 's' },
  min: { group: 'time', factorToBase: 60, label: 'min' },
  h: { group: 'time', factorToBase: 3600, label: 'h' },
  hr: { group: 'time', factorToBase: 3600, label: 'h' },
  d: { group: 'time', factorToBase: 86400, label: 'd' },
  day: { group: 'time', factorToBase: 86400, label: 'd' },
};

type TempUnit = 'c' | 'f' | 'k';

function normalizeTempUnit(raw: string): TempUnit | null {
  const lower = raw.toLowerCase().replace(/^°/, '');
  if (lower === 'c' || lower === 'celsius') return 'c';
  if (lower === 'f' || lower === 'fahrenheit') return 'f';
  if (lower === 'k' || lower === 'kelvin') return 'k';
  return null;
}

function convertTemperature(value: number, from: TempUnit, to: TempUnit): number {
  let celsius = value;
  if (from === 'f') celsius = ((value - 32) * 5) / 9;
  else if (from === 'k') celsius = value - 273.15;

  if (to === 'c') return celsius;
  if (to === 'f') return (celsius * 9) / 5 + 32;
  return celsius + 273.15;
}

const TEMP_LABELS: Record<TempUnit, string> = {
  c: '°C',
  f: '°F',
  k: 'K',
};

const UNIT_CONVERSION_RE =
  /^(-?\d+(?:\.\d+)?)\s*(°?[a-zA-Z]+)\s+(?:to|in|->|=>|=)\s+(°?[a-zA-Z]+)$/i;

function evaluateUnitConversion(input: string): SafeMathEvalResult | null {
  const match = UNIT_CONVERSION_RE.exec(input.trim());
  if (!match) return null;

  const rawNum = Number(match[1]);
  if (!Number.isFinite(rawNum) || Math.abs(rawNum) > MAX_ABS_VALUE) return null;

  const fromRaw = match[2];
  const toRaw = match[3];
  const fromLower = fromRaw.toLowerCase();
  const toLower = toRaw.toLowerCase();

  // Temperature conversion
  const fromTemp = normalizeTempUnit(fromLower);
  const toTemp = normalizeTempUnit(toLower);
  if (fromTemp && toTemp && fromTemp !== toTemp) {
    const converted = convertTemperature(rawNum, fromTemp, toTemp);
    if (!Number.isFinite(converted) || Math.abs(converted) > MAX_ABS_VALUE) return null;
    const numText = formatMathNumber(converted);
    const unitLabel = TEMP_LABELS[toTemp];
    return {
      kind: 'unit',
      expression: `${match[1]}${TEMP_LABELS[fromTemp]} → ${unitLabel}`,
      value: converted,
      formatted: `${numText} ${unitLabel}`,
      copyText: `${numText}${unitLabel}`,
      unitLabel,
    };
  }

  // Linear unit conversion
  const fromSpec = LINEAR_UNITS[fromLower];
  const toSpec = LINEAR_UNITS[toLower];
  if (!fromSpec || !toSpec || fromSpec.group !== toSpec.group || fromSpec.label === toSpec.label) {
    return null;
  }

  const converted = (rawNum * fromSpec.factorToBase) / toSpec.factorToBase;
  if (!Number.isFinite(converted) || Math.abs(converted) > MAX_ABS_VALUE) return null;

  const numText = formatMathNumber(converted);
  return {
    kind: 'unit',
    expression: `${match[1]} ${fromSpec.label} → ${toSpec.label}`,
    value: converted,
    formatted: `${numText} ${toSpec.label}`,
    copyText: `${numText}${toSpec.label}`,
    unitLabel: toSpec.label,
  };
}

/**
 * Evaluate a pure arithmetic expression or unit conversion string safely without `eval`/`Function`.
 * Returns `null` for plain numbers, unsupported units (e.g. currencies), or non-math text.
 */
export function evaluateSafeMathOrUnit(rawInput: string): SafeMathEvalResult | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > MAX_EXPR_LENGTH) return null;

  const unitResult = evaluateUnitConversion(trimmed);
  if (unitResult) return unitResult;

  const normalized = normalizeMathChars(trimmed);
  if (!normalized || normalized.length > MAX_EXPR_LENGTH) return null;

  const tokens = tokenizeArithmetic(normalized);
  if (!tokens || tokens.length < 3) return null;

  const value = parseAndEvaluateTokens(tokens);
  if (value === null) return null;

  const formatted = formatMathNumber(value);
  if (!formatted) return null;

  return {
    kind: 'math',
    expression: normalized,
    value,
    formatted,
    copyText: formatted,
  };
}

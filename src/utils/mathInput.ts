import type { SpeedUnit, UnitSystem } from "../types";

export const MM_PER_INCH = 25.4;

export function mmToDisplay(mm: number, unit: UnitSystem): number {
  return unit === "in" ? mm / MM_PER_INCH : mm;
}

export function displayToMm(val: number, unit: UnitSystem): number {
  return unit === "in" ? val * MM_PER_INCH : val;
}

export function formatSpeed(mmMin: number, speedUnit: SpeedUnit): string {
  if (speedUnit === "mm_sec") {
    return `${(mmMin / 60).toFixed(1)} mm/sn`;
  }
  return `${Math.round(mmMin)} mm/dk`;
}

type Token =
  | { type: "num"; value: number }
  | { type: "op"; value: "+" | "-" | "*" | "/" }
  | { type: "lparen" }
  | { type: "rparen" };

function tokenize(expr: string, defaultUnit: UnitSystem): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const s = expr.replace(/,/g, ".").trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let start = i;
      while (i < s.length && /[0-9.]/.test(s[i])) i += 1;
      const num = parseFloat(s.slice(start, i));
      if (!Number.isFinite(num)) return null;

      // Opsiyonel birim eki: mm, cm, in, "
      while (i < s.length && /\s/.test(s[i])) i += 1;
      const rest = s.slice(i).toLowerCase();
      let scaled = num;
      if (rest.startsWith("mm")) {
        // Explicit mm -> hedef birim mm ise 1, in ise /25.4
        scaled = defaultUnit === "in" ? num / MM_PER_INCH : num;
        i += 2;
      } else if (rest.startsWith("cm")) {
        const mm = num * 10;
        scaled = defaultUnit === "in" ? mm / MM_PER_INCH : mm;
        i += 2;
      } else if (rest.startsWith("in")) {
        scaled = defaultUnit === "in" ? num : num * MM_PER_INCH;
        i += 2;
      } else if (rest.startsWith('"')) {
        scaled = defaultUnit === "in" ? num : num * MM_PER_INCH;
        i += 1;
      }
      tokens.push({ type: "num", value: scaled });
      continue;
    }
    return null;
  }
  return tokens;
}

/**
 * `eval` / `Function` kullanmadan güvenli aritmetik ifade çözücü.
 * Örnek: `"120/2"`, `"50+3.5"`, `"(10+5)*2"`, `"2in"`, `"1.5cm"`.
 * Sonuç aktif `unitSystem` biriminde döner.
 */
export function evaluateMathExpression(
  raw: string,
  unitSystem: UnitSystem = "mm",
): number | null {
  const tokens = tokenize(raw, unitSystem);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parsePrimary = (): number | null => {
    const t = peek();
    if (!t) return null;
    if (t.type === "op" && (t.value === "+" || t.value === "-")) {
      consume();
      const inner = parsePrimary();
      if (inner === null) return null;
      return t.value === "-" ? -inner : inner;
    }
    if (t.type === "num") {
      consume();
      return t.value;
    }
    if (t.type === "lparen") {
      consume();
      const val = parseExpr();
      if (val === null) return null;
      if (peek()?.type !== "rparen") return null;
      consume();
      return val;
    }
    return null;
  };

  const parseTerm = (): number | null => {
    let left = parsePrimary();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.type === "op" && (t.value === "*" || t.value === "/")) {
        consume();
        const right = parsePrimary();
        if (right === null) return null;
        if (t.value === "/") {
          if (Math.abs(right) < 1e-12) return null;
          left /= right;
        } else {
          left *= right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.type === "op" && (t.value === "+" || t.value === "-")) {
        consume();
        const right = parseTerm();
        if (right === null) return null;
        left = t.value === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) {
    return null;
  }
  return result;
}

import {
  buildExpressionPMF,
  computeAdvancedDamage,
  convolvePMF,
  parseDiceExpression,
  summarizePMF,
  type AdvancedDamageConfig,
  type PMF,
} from "./damage";

// ---------------------------------------------------------------------------
// Turn Builder: a list of damage instances whose distributions are summed
// (convolved) into a single per-turn damage distribution.
// ---------------------------------------------------------------------------

export type TurnEntryConfig =
  | { kind: "basic"; expression: string }
  | { kind: "advanced"; config: AdvancedDamageConfig };

export interface TurnEntry {
  id: string;
  label: string;
  config: TurnEntryConfig;
}

export type EntryEvaluation =
  | { ok: true; pmf: PMF; mean: number }
  | { ok: false; error: string };

export function evaluateTurnEntry(config: TurnEntryConfig): EntryEvaluation {
  if (config.kind === "basic") {
    const parsed = parseDiceExpression(config.expression);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const pmf = buildExpressionPMF(parsed.terms);
    return { ok: true, pmf, mean: summarizePMF(pmf).mean };
  }
  const result = computeAdvancedDamage(config.config);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, pmf: result.overallPMF, mean: result.overall.mean };
}

/** Sums independent damage instances by convolving their distributions. */
export function combineTurnPMFs(pmfs: readonly PMF[]): PMF {
  let total: PMF = new Map([[0, 1]]);
  for (const pmf of pmfs) total = convolvePMF(total, pmf);
  return total;
}

function signed(n: number): string {
  return n >= 0 ? `+${n}` : `−${Math.abs(n)}`;
}

function compactExpr(expr: string): string {
  const parsed = parseDiceExpression(expr);
  return parsed.ok ? parsed.normalized : expr.trim();
}

/** Human-readable one-line description of a turn entry. */
export function describeTurnEntry(config: TurnEntryConfig): string {
  if (config.kind === "basic") return compactExpr(config.expression);

  const c = config.config;
  const parts: string[] = [];
  const isAttack = c.resolution === "attack";
  parts.push(`${isAttack ? "Strike" : "Basic Save"} ${compactExpr(c.baseExpression)}`);

  if (c.probMode === "raw") {
    parts.push(
      isAttack
        ? `${c.rawProbPercent}% to hit`
        : `${c.rawProbPercent}% save chance`,
    );
  } else if (isAttack) {
    parts.push(`${signed(c.rollModifier)} vs AC ${c.targetDC}`);
  } else {
    parts.push(`DC ${c.targetDC} vs ${signed(c.rollModifier)}`);
  }
  if (c.probMode === "roll" && c.extraRollMod !== 0) {
    parts.push(`${isAttack ? "mod" : "save mod"} ${signed(c.extraRollMod)}`);
  }

  const critExtra = c.critExtraExpression.trim();
  if (critExtra) parts.push(`crit +${compactExpr(critExtra)}`);
  if (isAttack && c.fatalDie > 0) parts.push(`fatal d${c.fatalDie}`);
  if (c.weakness > 0) parts.push(`weak ${c.weakness}`);
  if (c.resistance > 0) parts.push(`resist ${c.resistance}`);

  return parts.join(" · ");
}

// ---------------------------------------------------------------------------
// Persistence helpers (browser storage)
// ---------------------------------------------------------------------------

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseAdvancedConfig(raw: unknown): AdvancedDamageConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.resolution !== "attack" && r.resolution !== "save") return null;
  if (r.probMode !== "roll" && r.probMode !== "raw") return null;
  if (
    !isFiniteNumber(r.rollModifier) ||
    !isFiniteNumber(r.targetDC) ||
    !isFiniteNumber(r.extraRollMod) ||
    !isFiniteNumber(r.rawProbPercent) ||
    !isFiniteNumber(r.weakness) ||
    !isFiniteNumber(r.resistance)
  ) {
    return null;
  }
  if (typeof r.baseExpression !== "string") return null;
  if (typeof r.critExtraExpression !== "string") return null;
  if (r.fatalDie !== 0 && r.fatalDie !== 8 && r.fatalDie !== 10 && r.fatalDie !== 12) {
    return null;
  }
  return {
    resolution: r.resolution,
    probMode: r.probMode,
    rollModifier: r.rollModifier,
    targetDC: r.targetDC,
    extraRollMod: r.extraRollMod,
    rawProbPercent: r.rawProbPercent,
    baseExpression: r.baseExpression,
    critExtraExpression: r.critExtraExpression,
    fatalDie: r.fatalDie,
    weakness: r.weakness,
    resistance: r.resistance,
  };
}

/** Parses stored turn entries, silently dropping anything malformed. */
export function parseStoredTurn(json: string | null): TurnEntry[] {
  if (!json) return [];
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];

  const out: TurnEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== "string" || typeof e.label !== "string") continue;
    const cfg = e.config as Record<string, unknown> | undefined;
    if (!cfg || typeof cfg !== "object") continue;
    if (cfg.kind === "basic" && typeof cfg.expression === "string") {
      out.push({
        id: e.id,
        label: e.label,
        config: { kind: "basic", expression: cfg.expression },
      });
    } else if (cfg.kind === "advanced") {
      const adv = parseAdvancedConfig(cfg.config);
      if (adv) {
        out.push({
          id: e.id,
          label: e.label,
          config: { kind: "advanced", config: adv },
        });
      }
    }
  }
  return out;
}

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

export type TurnEntryTiming = "action" | "reaction";

export const DEFAULT_REACTION_TRIGGER_PERCENT = 50;

export interface TurnEntry {
  id: string;
  label: string;
  config: TurnEntryConfig;
  /** Defaults to "action" (always happens). */
  timing?: TurnEntryTiming;
  /** 0-100; chance a reaction is triggered each round. Only used for reactions. */
  triggerPercent?: number;
}

/** Probability (0-1) that this entry's damage happens in a given round. */
export function entryTriggerProbability(
  entry: Pick<TurnEntry, "timing" | "triggerPercent">,
): number {
  if (entry.timing !== "reaction") return 1;
  const pct = entry.triggerPercent ?? DEFAULT_REACTION_TRIGGER_PERCENT;
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, pct)) / 100;
}

/** Mixes a damage distribution with "no damage" at (1 - probability). */
export function applyTriggerProbability(pmf: PMF, probability: number): PMF {
  if (probability >= 1) return pmf;
  const out: PMF = new Map();
  const p = Math.max(0, probability);
  for (const [v, pr] of pmf) out.set(v, pr * p);
  out.set(0, (out.get(0) ?? 0) + (1 - p));
  return out;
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

// ---------------------------------------------------------------------------
// Kill statistics: repeat the same turn until cumulative damage >= enemy HP.
// ---------------------------------------------------------------------------

export interface KillStats {
  /** Expected number of turns to kill (E[T]); Infinity if the enemy can't die. */
  expectedTurns: number;
  /** P(kill within 3 turns) */
  pKill3: number;
  /** P(kill within 5 turns) */
  pKill5: number;
}

const KILL_MAX_TURNS = 2000;
const KILL_TAIL_EPSILON = 1e-10;

/**
 * Assumes each turn deals an independent copy of `turnPMF`. Tracks only the
 * damage distribution of still-alive outcomes (cumulative damage < hp), so
 * P(alive after n turns) is that sub-distribution's total mass, and
 * E[T] = sum over n >= 0 of P(alive after n turns).
 */
export function computeKillStats(turnPMF: PMF, hp: number): KillStats {
  if (!Number.isFinite(hp) || hp <= 0) {
    return { expectedTurns: 0, pKill3: 1, pKill5: 1 };
  }

  // Negative totals (e.g. "1d4 - 5") can't heal the enemy.
  const step: PMF = new Map();
  for (const [v, p] of turnPMF) {
    const dmg = Math.max(0, v);
    step.set(dmg, (step.get(dmg) ?? 0) + p);
  }

  let alive: PMF = new Map([[0, 1]]);
  let expectedTurns = 0; // accumulates P(alive after n turns), n = 0, 1, ...
  let pKill3 = 0;
  let pKill5 = 0;
  let aliveMass = 1;

  for (let n = 0; n < KILL_MAX_TURNS; n++) {
    expectedTurns += aliveMass;
    if (n === 3) pKill3 = 1 - aliveMass;
    if (n === 5) pKill5 = 1 - aliveMass;

    const next: PMF = new Map();
    for (const [va, pa] of alive) {
      for (const [vb, pb] of step) {
        const sum = va + vb;
        if (sum >= hp) continue; // killed; no longer tracked
        next.set(sum, (next.get(sum) ?? 0) + pa * pb);
      }
    }
    alive = next;
    aliveMass = 0;
    for (const p of alive.values()) aliveMass += p;

    if (aliveMass < KILL_TAIL_EPSILON && n >= 5) {
      return { expectedTurns, pKill3, pKill5 };
    }
  }

  // Still alive after the cap: treat as effectively unkillable.
  return {
    expectedTurns: Number.POSITIVE_INFINITY,
    pKill3: pKill3 || 1 - aliveMass,
    pKill5: pKill5 || 1 - aliveMass,
  };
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
    const timing =
      e.timing === "reaction" && isFiniteNumber(e.triggerPercent)
        ? {
            timing: "reaction" as const,
            triggerPercent: Math.max(0, Math.min(100, e.triggerPercent)),
          }
        : {};
    if (cfg.kind === "basic" && typeof cfg.expression === "string") {
      out.push({
        id: e.id,
        label: e.label,
        config: { kind: "basic", expression: cfg.expression },
        ...timing,
      });
    } else if (cfg.kind === "advanced") {
      const adv = parseAdvancedConfig(cfg.config);
      if (adv) {
        out.push({
          id: e.id,
          label: e.label,
          config: { kind: "advanced", config: adv },
          ...timing,
        });
      }
    }
  }
  return out;
}

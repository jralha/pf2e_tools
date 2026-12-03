import { describe, expect, it } from "vitest";
import { summarizePMF, type AdvancedDamageConfig } from "./damage";
import {
  applyTriggerProbability,
  combineTurnPMFs,
  entryTriggerProbability,
  computeKillStats,
  describeTurnEntry,
  evaluateTurnEntry,
  parseStoredTurn,
  type TurnEntry,
} from "./turn";

const strike: AdvancedDamageConfig = {
  resolution: "attack",
  probMode: "roll",
  rollModifier: 10,
  targetDC: 18,
  extraRollMod: 0,
  rawProbPercent: 65,
  baseExpression: "1d8 + 4",
  critExtraExpression: "",
  fatalDie: 0,
  weakness: 0,
  resistance: 0,
};

describe("evaluateTurnEntry", () => {
  it("evaluates a basic dice expression", () => {
    const r = evaluateTurnEntry({ kind: "basic", expression: "2d6 + 2" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mean).toBeCloseTo(9, 6);
  });

  it("evaluates an advanced strike with its full outcome distribution", () => {
    const r = evaluateTurnEntry({ kind: "advanced", config: strike });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // +10 vs AC 18: 15% crit (17 avg), 50% hit (8.5 avg) -> 2.55 + 4.25
    expect(r.mean).toBeCloseTo(6.8, 6);
    const total = Array.from(r.pmf.values()).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it("reports invalid expressions", () => {
    expect(evaluateTurnEntry({ kind: "basic", expression: "2d6 + foo" }).ok).toBe(false);
    expect(
      evaluateTurnEntry({
        kind: "advanced",
        config: { ...strike, baseExpression: "" },
      }).ok,
    ).toBe(false);
  });
});

describe("combineTurnPMFs", () => {
  it("returns a certain 0 for an empty turn", () => {
    const s = summarizePMF(combineTurnPMFs([]));
    expect(s.mean).toBe(0);
    expect(s.max).toBe(0);
  });

  it("sums distributions: means add and range spans both", () => {
    const a = evaluateTurnEntry({ kind: "basic", expression: "1d6" });
    const b = evaluateTurnEntry({ kind: "basic", expression: "1d6" });
    if (!a.ok || !b.ok) throw new Error("bad setup");
    const s = summarizePMF(combineTurnPMFs([a.pmf, b.pmf]));
    expect(s.mean).toBeCloseTo(7, 9);
    expect(s.min).toBe(2);
    expect(s.max).toBe(12);
    expect(s.bins.find((x) => x.value === 7)?.probability).toBeCloseTo(6 / 36, 9);
  });

  it("turn mean equals the sum of entry means for strikes at different MAP", () => {
    const first = evaluateTurnEntry({ kind: "advanced", config: strike });
    const second = evaluateTurnEntry({
      kind: "advanced",
      config: { ...strike, extraRollMod: -5 },
    });
    if (!first.ok || !second.ok) throw new Error("bad setup");
    const s = summarizePMF(combineTurnPMFs([first.pmf, second.pmf]));
    expect(s.mean).toBeCloseTo(first.mean + second.mean, 9);
  });
});

describe("describeTurnEntry", () => {
  it("describes basic entries by their normalized expression", () => {
    expect(describeTurnEntry({ kind: "basic", expression: "2d6 + 2" })).toBe("2d6 + 2");
  });

  it("describes advanced strikes with modifiers and traits", () => {
    const label = describeTurnEntry({
      kind: "advanced",
      config: {
        ...strike,
        extraRollMod: -5,
        critExtraExpression: "1d8",
        fatalDie: 10,
        weakness: 5,
      },
    });
    expect(label).toBe(
      "Strike 1d8 + 4 · +10 vs AC 18 · mod −5 · crit +1d8 · fatal d10 · weak 5",
    );
  });

  it("describes basic saves and raw-probability entries", () => {
    expect(
      describeTurnEntry({
        kind: "advanced",
        config: { ...strike, resolution: "save", baseExpression: "6d6", targetDC: 25, rollModifier: 12 },
      }),
    ).toBe("Basic Save 6d6 · DC 25 vs +12");
    expect(
      describeTurnEntry({ kind: "advanced", config: { ...strike, probMode: "raw" } }),
    ).toBe("Strike 1d8 + 4 · 65% to hit");
  });
});

describe("parseStoredTurn", () => {
  it("round-trips valid entries and drops malformed ones", () => {
    const entries: TurnEntry[] = [
      { id: "a", label: "2d6+2", config: { kind: "basic", expression: "2d6 + 2" } },
      { id: "b", label: "Strike", config: { kind: "advanced", config: strike } },
    ];
    const json = JSON.stringify([
      ...entries,
      { id: "c", label: "bad", config: { kind: "advanced", config: { resolution: "nope" } } },
      "junk",
    ]);
    expect(parseStoredTurn(json)).toEqual(entries);
  });

  it("returns an empty list for missing or invalid JSON", () => {
    expect(parseStoredTurn(null)).toEqual([]);
    expect(parseStoredTurn("{not json")).toEqual([]);
    expect(parseStoredTurn('{"a":1}')).toEqual([]);
  });
});

describe("computeKillStats", () => {
  it("is deterministic for a fixed damage turn", () => {
    const pmf = new Map([[10, 1]]);
    const s = computeKillStats(pmf, 25);
    expect(s.expectedTurns).toBeCloseTo(3, 9);
    expect(s.pKill3).toBeCloseTo(1, 9);
    expect(s.pKill5).toBeCloseTo(1, 9);
    expect(computeKillStats(pmf, 40).pKill3).toBeCloseTo(0, 9);
    expect(computeKillStats(pmf, 40).pKill5).toBeCloseTo(1, 9);
  });

  it("matches the geometric distribution for a 50% one-shot", () => {
    const pmf = new Map([[0, 0.5], [10, 0.5]]);
    const s = computeKillStats(pmf, 10);
    expect(s.expectedTurns).toBeCloseTo(2, 6);
    expect(s.pKill3).toBeCloseTo(1 - 0.5 ** 3, 9);
    expect(s.pKill5).toBeCloseTo(1 - 0.5 ** 5, 9);
  });

  it("reports infinity when no damage is ever dealt", () => {
    const s = computeKillStats(new Map([[0, 1]]), 10);
    expect(s.expectedTurns).toBe(Infinity);
    expect(s.pKill3).toBe(0);
    expect(s.pKill5).toBe(0);
  });
});

describe("reaction trigger probability", () => {
  it("treats entries as always happening unless they are reactions", () => {
    expect(entryTriggerProbability({})).toBe(1);
    expect(entryTriggerProbability({ timing: "action", triggerPercent: 20 })).toBe(1);
    expect(entryTriggerProbability({ timing: "reaction", triggerPercent: 25 })).toBe(0.25);
    expect(entryTriggerProbability({ timing: "reaction", triggerPercent: 250 })).toBe(1);
  });

  it("scales the mean and keeps total probability at 1", () => {
    const r = evaluateTurnEntry({ kind: "basic", expression: "2d6 + 2" });
    if (!r.ok) throw new Error("bad setup");
    const weighted = applyTriggerProbability(r.pmf, 0.3);
    const s = summarizePMF(weighted);
    expect(s.mean).toBeCloseTo(r.mean * 0.3, 9);
    expect(s.chanceNonZero).toBeCloseTo(0.3, 9);
    expect(Array.from(weighted.values()).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });

  it("feeds into kill stats", () => {
    const weighted = applyTriggerProbability(new Map([[10, 1]]), 0.5);
    const s = computeKillStats(weighted, 10);
    expect(s.expectedTurns).toBeCloseTo(2, 6);
    expect(s.pKill3).toBeCloseTo(0.875, 9);
  });

  it("round-trips reaction settings through storage", () => {
    const entries: TurnEntry[] = [
      {
        id: "r",
        label: "Reactive Strike",
        config: { kind: "advanced", config: strike },
        timing: "reaction",
        triggerPercent: 40,
      },
    ];
    expect(parseStoredTurn(JSON.stringify(entries))).toEqual(entries);
  });
});
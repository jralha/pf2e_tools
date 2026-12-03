import { useEffect, useMemo, useRef, useState } from "react";
import { ChartColumn, Check, ListPlus, Trash2, X } from "lucide-react";
import { summarizePMF, type DistributionSummary } from "../../lib/pf2e/damage";
import {
  applyTriggerProbability,
  combineTurnPMFs,
  computeKillStats,
  DEFAULT_REACTION_TRIGGER_PERCENT,
  entryTriggerProbability,
  evaluateTurnEntry,
  type TurnEntry,
  type TurnEntryTiming,
} from "../../lib/pf2e/turn";
import { DamageHistogram } from "./DamageHistogram";

interface AddToTurnButtonProps {
  onAdd: () => void;
  disabled?: boolean;
}

export function AddToTurnButton({ onAdd, disabled }: AddToTurnButtonProps) {
  const [justAdded, setJustAdded] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const handleClick = () => {
    onAdd();
    setJustAdded(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setJustAdded(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      className="inline-flex items-center gap-1.5 rounded-lg border border-crimson-600/30 dark:border-gold-500/30 bg-crimson-600/5 dark:bg-gold-500/10 px-3 py-1.5 text-xs font-semibold text-crimson-700 dark:text-gold-400 hover:bg-crimson-600/10 dark:hover:bg-gold-500/20 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {justAdded ? (
        <Check className="h-3.5 w-3.5" />
      ) : (
        <ListPlus className="h-3.5 w-3.5" />
      )}
      {justAdded ? "Added to Turn" : "Add to Turn Builder"}
    </button>
  );
}

interface TurnBuilderProps {
  entries: readonly TurnEntry[];
  onRemove: (id: string) => void;
  onUpdate: (
    id: string,
    patch: { timing?: TurnEntryTiming; triggerPercent?: number },
  ) => void;
  onClear: () => void;
}

interface PlottedTurn {
  signature: string;
  summary: DistributionSummary;
  count: number;
}

function signatureOf(entries: readonly TurnEntry[]): string {
  return entries
    .map((e) => `${e.id}:${e.timing ?? "action"}:${entryTriggerProbability(e)}`)
    .join("|");
}

export function TurnBuilder({
  entries,
  onRemove,
  onUpdate,
  onClear,
}: TurnBuilderProps) {
  const [plotted, setPlotted] = useState<PlottedTurn | null>(null);
  const [hideZero, setHideZero] = useState(false);
  const [enemyHpInput, setEnemyHpInput] = useState("");

  const evaluations = useMemo(
    () =>
      entries.map((e) => {
        const result = evaluateTurnEntry(e.config);
        const trigger = entryTriggerProbability(e);
        // Reactions only deal damage when triggered; fold that into the PMF.
        const weighted = result.ok
          ? {
              pmf: applyTriggerProbability(result.pmf, trigger),
              mean: result.mean * trigger,
            }
          : null;
        return { entry: e, result, trigger, weighted };
      }),
    [entries],
  );

  const validCount = evaluations.filter((e) => e.weighted).length;
  const expectedTotal = evaluations.reduce(
    (sum, e) => sum + (e.weighted ? e.weighted.mean : 0),
    0,
  );

  const enemyHp = enemyHpInput.trim() === "" ? NaN : Math.floor(Number(enemyHpInput));
  const hasEnemyHp = Number.isFinite(enemyHp) && enemyHp > 0;

  const killStats = useMemo(() => {
    if (!hasEnemyHp) return null;
    const pmfs = evaluations.flatMap((e) => (e.weighted ? [e.weighted.pmf] : []));
    if (pmfs.length === 0) return null;
    return computeKillStats(combineTurnPMFs(pmfs), enemyHp);
  }, [evaluations, hasEnemyHp, enemyHp]);

  const currentSignature = signatureOf(entries);
  const isStale = plotted !== null && plotted.signature !== currentSignature;

  const handlePlot = () => {
    const pmfs = evaluations.flatMap((e) => (e.weighted ? [e.weighted.pmf] : []));
    setPlotted({
      signature: currentSignature,
      summary: summarizePMF(combineTurnPMFs(pmfs)),
      count: pmfs.length,
    });
  };

  const handleClear = () => {
    onClear();
    setPlotted(null);
  };

  return (
    <section className="rounded-xl border border-stone-200 border-t-4 border-t-crimson-600 dark:border-zinc-800 dark:border-t-gold-500 bg-stone-50/60 dark:bg-zinc-900/70 p-5 shadow-xs space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-stone-900 dark:text-zinc-100">
            Turn Summary
          </h2>
          <p className="text-xs text-stone-500 dark:text-zinc-400">
            Everything you add from Step 1 shows up here. Plot the combined
            damage for the whole turn.
          </p>
        </div>

        {entries.length > 0 && (
          <div className="text-right">
            <div className="text-xs font-semibold uppercase tracking-wider text-stone-500 dark:text-zinc-400">
              Expected Turn Damage
            </div>
            <div className="text-3xl font-bold tabular-nums text-crimson-700 dark:text-gold-400">
              {expectedTotal.toFixed(2)}
            </div>
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-stone-300 dark:border-zinc-700 p-6 text-center text-sm text-stone-500 dark:text-zinc-400">
          No actions yet. Use{" "}
          <strong className="font-semibold text-stone-700 dark:text-zinc-300">
            Add to Turn Builder
          </strong>{" "}
          on a damage result to start building a turn.
        </div>
      ) : (
        <>
          <ol className="divide-y divide-stone-100 dark:divide-zinc-800 rounded-lg border border-stone-200 dark:border-zinc-800">
            {evaluations.map(({ entry, result, weighted, trigger }, idx) => {
              const isReaction = entry.timing === "reaction";
              const pct = Math.round(trigger * 100);
              return (
                <li key={entry.id} className="px-3 py-2 text-sm space-y-2">
                  <div className="flex items-center gap-3">
                    <span className="w-5 shrink-0 text-xs tabular-nums text-stone-400 dark:text-zinc-500">
                      {idx + 1}.
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-stone-800 dark:text-zinc-200">
                      {entry.label}
                    </span>
                    {result.ok && weighted ? (
                      <span className="shrink-0 text-xs tabular-nums text-stone-600 dark:text-zinc-400">
                        avg{" "}
                        <strong className="text-stone-900 dark:text-zinc-100">
                          {weighted.mean.toFixed(2)}
                        </strong>
                        {isReaction && (
                          <span className="ml-1 text-stone-400 dark:text-zinc-500">
                            ({result.mean.toFixed(2)} if triggered)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-crimson-600 dark:text-crimson-400">
                        invalid
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemove(entry.id)}
                      aria-label={`Remove ${entry.label}`}
                      className="shrink-0 rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-crimson-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-gold-400 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pl-8">
                    <div
                      className="inline-flex rounded-md border border-stone-200 dark:border-zinc-700 overflow-hidden text-[11px]"
                      role="group"
                      aria-label={`Timing for ${entry.label}`}
                    >
                      {(["action", "reaction"] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={(entry.timing ?? "action") === t}
                          onClick={() =>
                            onUpdate(entry.id, {
                              timing: t,
                              ...(t === "reaction" &&
                              entry.triggerPercent === undefined
                                ? { triggerPercent: DEFAULT_REACTION_TRIGGER_PERCENT }
                                : {}),
                            })
                          }
                          className={`px-2.5 py-1 font-medium capitalize cursor-pointer ${
                            (entry.timing ?? "action") === t
                              ? "bg-stone-800 text-white dark:bg-zinc-200 dark:text-zinc-950"
                              : "bg-stone-50 text-stone-600 dark:bg-zinc-950 dark:text-zinc-400"
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>

                    {isReaction && (
                      <div className="flex min-w-48 flex-1 items-center gap-2 rounded-md border border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-2.5 py-1">
                        <label
                          htmlFor={`trigger-${entry.id}`}
                          className="shrink-0 text-[11px] font-medium text-stone-600 dark:text-zinc-400"
                        >
                          Trigger chance
                        </label>
                        <input
                          id={`trigger-${entry.id}`}
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={pct}
                          onChange={(e) =>
                            onUpdate(entry.id, {
                              triggerPercent: Number(e.target.value),
                            })
                          }
                          className="min-w-0 flex-1 accent-crimson-600 dark:accent-gold-400 cursor-pointer"
                        />
                        <span className="w-9 shrink-0 text-right text-xs font-semibold tabular-nums text-crimson-700 dark:text-gold-400">
                          {pct}%
                        </span>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="rounded-lg border border-stone-200 dark:border-zinc-800 p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor="enemy-hp"
                className="text-xs font-medium text-stone-700 dark:text-zinc-300"
              >
                Enemy HP
              </label>
              <input
                id="enemy-hp"
                type="number"
                min={1}
                max={1000}
                inputMode="numeric"
                value={enemyHpInput}
                onChange={(e) => setEnemyHpInput(e.target.value)}
                placeholder="e.g. 120"
                className="w-28 rounded-lg border border-stone-300 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-3 py-1.5 text-sm tabular-nums text-stone-900 dark:text-zinc-100"
              />
              <span className="text-[11px] text-stone-500 dark:text-zinc-400">
                Optional. Assumes this turn repeats every round.
              </span>
            </div>

            {killStats && (
              <div className="grid grid-cols-3 gap-3 text-xs tabular-nums">
                <div>
                  <span className="block text-stone-500 dark:text-zinc-400">
                    TTK (turns to kill)
                  </span>
                  <strong className="text-sm text-crimson-700 dark:text-gold-400">
                    {Number.isFinite(killStats.expectedTurns)
                      ? killStats.expectedTurns.toFixed(2)
                      : "∞"}
                  </strong>
                </div>
                <div>
                  <span className="block text-stone-500 dark:text-zinc-400">
                    P(K3) · kill within 3 turns
                  </span>
                  <strong className="text-sm text-stone-900 dark:text-zinc-100">
                    {(killStats.pKill3 * 100).toFixed(1)}%
                  </strong>
                </div>
                <div>
                  <span className="block text-stone-500 dark:text-zinc-400">
                    P(K5) · kill within 5 turns
                  </span>
                  <strong className="text-sm text-stone-900 dark:text-zinc-100">
                    {(killStats.pKill5 * 100).toFixed(1)}%
                  </strong>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-stone-500 hover:bg-stone-100 hover:text-crimson-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-gold-400 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear all
            </button>
            <button
              type="button"
              onClick={handlePlot}
              disabled={validCount === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-crimson-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-crimson-700 dark:bg-gold-500 dark:text-zinc-950 dark:hover:bg-gold-400 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChartColumn className="h-4 w-4" />
              {plotted ? "Re-plot Turn" : "Plot Turn"}
            </button>
          </div>
        </>
      )}

      {plotted && (
        <div className="space-y-3">
          {isStale && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
              The turn has changed since this plot was made. Click{" "}
              <strong>Re-plot Turn</strong> to update it.
            </div>
          )}

          <div className={isStale ? "opacity-50 transition-opacity" : undefined}>
            <div className="mb-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
              <div>
                <span className="block text-stone-500 dark:text-zinc-400">
                  Expected
                </span>
                <strong className="text-sm text-crimson-700 dark:text-gold-400">
                  {plotted.summary.mean.toFixed(2)}
                </strong>
              </div>
              <div>
                <span className="block text-stone-500 dark:text-zinc-400">
                  Median / Std Dev
                </span>
                <strong className="text-sm text-stone-900 dark:text-zinc-100">
                  {plotted.summary.median} / {plotted.summary.stdDev.toFixed(1)}
                </strong>
              </div>
              <div>
                <span className="block text-stone-500 dark:text-zinc-400">
                  Range
                </span>
                <strong className="text-sm text-stone-900 dark:text-zinc-100">
                  {plotted.summary.min} – {plotted.summary.max}
                </strong>
              </div>
              <div>
                <span className="block text-stone-500 dark:text-zinc-400">
                  Chance to deal damage
                </span>
                <strong className="text-sm text-stone-900 dark:text-zinc-100">
                  {(plotted.summary.chanceNonZero * 100).toFixed(1)}%
                </strong>
              </div>
            </div>

            <DamageHistogram
              title={`Turn Damage Distribution (${plotted.count} ${
                plotted.count === 1 ? "action" : "actions"
              })`}
              summary={plotted.summary}
              hideZero={hideZero}
              onToggleHideZero={setHideZero}
              showHideZeroOption={plotted.summary.min === 0}
            />
          </div>
        </div>
      )}
    </section>
  );
}

/* The checks on a budget the owner types, in one place so the Budget card and the Start dialog
   cannot disagree. They mirror the runner's own rules (bots/src/budget.ts setLimits), which are
   the ones that actually decide: this only saves a round trip and explains the mistake early. */

export const MAX_CAP_USD = 50;
export const MIN_WORKING_USD = 0.1;

const d = (n: number) => `$${n.toFixed(2)}`;

export interface BudgetCheck {
  capN: number;
  dailyN: number;
  /** What is left to spend after the reserved final report. */
  working: number;
  problem: string | null;
}

export function validateBudget(cap: string, daily: string, reserve: number): BudgetCheck {
  const capN = Number(cap);
  const dailyN = Number(daily);
  const working = Math.round((capN - reserve) * 100) / 100;
  let problem: string | null = null;
  if (!cap.trim() || !Number.isFinite(capN)) problem = "Enter the cap in dollars.";
  else if (capN > MAX_CAP_USD) problem = `The cap can be at most ${d(MAX_CAP_USD)}.`;
  else if (working < MIN_WORKING_USD) problem = `The cap must be at least ${d(reserve + MIN_WORKING_USD)}: ${d(reserve)} is kept for the final report.`;
  else if (!daily.trim() || !Number.isFinite(dailyN) || dailyN < 0.01) problem = "Enter a daily ceiling of at least $0.01.";
  else if (dailyN > working + 1e-9) problem = `The daily limit can't be more than ${d(working)} (the cap, less ${d(reserve)} kept for the final report).`;
  return { capN, dailyN, working, problem };
}

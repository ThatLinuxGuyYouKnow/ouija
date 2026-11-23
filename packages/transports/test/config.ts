/**
 * Property-test sizing, same convention as core/sync: CI (or OUIJA_FULL=1)
 * runs the full count, local runs use a quarter.
 */
const full = Boolean(process.env.CI) || process.env.OUIJA_FULL === "1";

export const runs = (ci: number): number => (full ? ci : Math.max(10, Math.ceil(ci / 4)));

/** Same sizing rule as the other packages: a quarter of CI runs locally. */
const full = Boolean(process.env.CI) || process.env.OUIJA_FULL === "1";
export const runs = (ci: number): number => (full ? ci : Math.max(10, Math.ceil(ci / 4)));

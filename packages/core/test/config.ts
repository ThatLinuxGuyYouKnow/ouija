/**
 * Property-test sizing. Crypto-heavy properties are slow (Ed25519 verify ~4 ms),
 * so local runs use a quarter of the CI count. CI, or SEANCE_FULL=1, runs everything.
 */
const full = Boolean(process.env.CI) || process.env.SEANCE_FULL === "1";

export const runs = (ci: number): number => (full ? ci : Math.max(10, Math.ceil(ci / 4)));

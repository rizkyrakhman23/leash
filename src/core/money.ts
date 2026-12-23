import { USDC_DECIMALS, USDC_PUBNET_SAC, USDC_TESTNET_SAC } from "../constants.js";

const ATOMIC_PER_USD = 10 ** USDC_DECIMALS;

/**
 * Convert an atomic USDC amount to USD.
 * Returns null for any asset that is not a known USDC SAC address, and for
 * atomic strings that are not non-negative integers. Callers deny those
 * payments with ASSET_NOT_PRICED instead of guessing a price.
 * `extraUsdAssets` are token contracts the caller declares to be worth $1 a
 * unit with 7 decimals, like USDC (a test token standing in for it).
 */
export function atomicToUsd(
  atomic: string,
  asset: string,
  extraUsdAssets: readonly string[] = [],
): number | null {
  if (asset !== USDC_TESTNET_SAC && asset !== USDC_PUBNET_SAC && !extraUsdAssets.includes(asset)) {
    return null;
  }
  if (!/^\d+$/.test(atomic)) {
    return null;
  }
  const parsed = BigInt(atomic);
  return Number(parsed) / ATOMIC_PER_USD;
}

export function usdToAtomic(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) {
    throw new RangeError(`usdToAtomic expects a finite, non-negative number, got ${usd}`);
  }
  return String(Math.round(usd * ATOMIC_PER_USD));
}

export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) {
    return "$NaN";
  }
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toFixed(4)}`;
}

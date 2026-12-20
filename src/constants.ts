import type { Network, WindowName } from "./types.js";

export const USDC_DECIMALS = 7;

export const USDC_TESTNET_SAC =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_PUBNET_SAC =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

export const STELLAR_TESTNET = "stellar:testnet";
export const STELLAR_PUBNET = "stellar:pubnet";

export const WINDOW_MS: Record<WindowName, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
};

export function explorerTxUrl(network: Network, hash: string): string {
  if (network === STELLAR_PUBNET) {
    return `https://stellar.expert/explorer/public/tx/${hash}`;
  }
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

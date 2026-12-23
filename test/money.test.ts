import { describe, expect, it } from "vitest";

import { USDC_PUBNET_SAC, USDC_TESTNET_SAC } from "../src/constants.js";
import { atomicToUsd, formatUsd, usdToAtomic } from "../src/core/money.js";

describe("atomicToUsd", () => {
  it("converts testnet USDC atomic units with 7 decimals", () => {
    expect(atomicToUsd("10000", USDC_TESTNET_SAC)).toBe(0.001);
    expect(atomicToUsd("10000000", USDC_TESTNET_SAC)).toBe(1);
    expect(atomicToUsd("0", USDC_TESTNET_SAC)).toBe(0);
  });

  it("converts pubnet USDC atomic units", () => {
    expect(atomicToUsd("25000000", USDC_PUBNET_SAC)).toBe(2.5);
  });

  it("returns null for an unknown asset", () => {
    expect(atomicToUsd("10000", "CUNKNOWNASSET")).toBeNull();
  });

  it("prices an extra asset the caller lists, with the same 7 decimals", () => {
    expect(atomicToUsd("500000", "CDEMOTOKEN", ["CDEMOTOKEN"])).toBe(0.05);
    expect(atomicToUsd("500000", "CDEMOTOKEN", ["COTHERTOKEN"])).toBeNull();
    expect(atomicToUsd("-1", "CDEMOTOKEN", ["CDEMOTOKEN"])).toBeNull();
  });

  it("returns null for garbage atomic strings", () => {
    expect(atomicToUsd("not-a-number", USDC_TESTNET_SAC)).toBeNull();
    expect(atomicToUsd("1.5", USDC_TESTNET_SAC)).toBeNull();
    expect(atomicToUsd("-10000", USDC_TESTNET_SAC)).toBeNull();
    expect(atomicToUsd("", USDC_TESTNET_SAC)).toBeNull();
  });
});

describe("usdToAtomic", () => {
  it("converts USD to 7-decimal atomic units", () => {
    expect(usdToAtomic(0.001)).toBe("10000");
    expect(usdToAtomic(1)).toBe("10000000");
    expect(usdToAtomic(0)).toBe("0");
  });

  it("rejects negative and non-finite values", () => {
    expect(() => usdToAtomic(-1)).toThrow(RangeError);
    expect(() => usdToAtomic(Number.NaN)).toThrow(RangeError);
  });
});

describe("formatUsd", () => {
  it("formats with four decimal places", () => {
    expect(formatUsd(0.001)).toBe("$0.0010");
    expect(formatUsd(5)).toBe("$5.0000");
    expect(formatUsd(4.999)).toBe("$4.9990");
  });
});

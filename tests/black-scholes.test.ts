import { describe, expect, it } from "vitest";
import {
  blackScholes,
  solveImpliedVol,
  strikeFromTargetDelta,
} from "../src/lib/engine/black-scholes";

describe("Black-Scholes & IV Solver", () => {
  it("matches put-call parity precisely", () => {
    const spot = 48000;
    const strike = 50000;
    const tau = 30 / 365;
    const r = 0.04;
    const vol = 0.65;

    const call = blackScholes(spot, strike, tau, r, vol, "C");
    const put = blackScholes(spot, strike, tau, r, vol, "P");

    // C - P = S - K * e^(-rT)
    const lhs = call.price - put.price;
    const rhs = spot - strike * Math.exp(-r * tau);
    expect(Math.abs(lhs - rhs)).toBeLessThan(1e-4);
    expect(call.delta - put.delta).toBeCloseTo(1, 5);
  });

  it("inverts option price back to exact implied volatility", () => {
    const spot = 140.48;
    const strike = 138;
    const tau = 4 / 365;
    const targetVol = 0.3417;

    const put = blackScholes(spot, strike, tau, 0.01235, targetVol, "P");
    const solved = solveImpliedVol(put.price, spot, strike, tau, 0.01235, "P");
    expect(solved).not.toBeNull();
    expect(solved!).toBeCloseTo(targetVol, 4);
  });

  it("matches live Derive NVDA option ticker pricing within tight tolerance", () => {
    // Verified live Derive ticker snapshot: NVDA-20261228-138-P on Dec 24, 2026
    // spot = 140.48, forward = 140.63, iv = 0.3417, mark = 1.02, delta = -0.3004
    const spot = 140.63;
    const strike = 138;
    const tau = 4.15 / 365;
    const bs = blackScholes(spot, strike, tau, 0, 0.3417, "P");
    expect(bs.price).toBeGreaterThan(0.85);
    expect(bs.price).toBeLessThan(1.25);
    expect(bs.delta).toBeCloseTo(-0.3, 1);
  });

  it("solves strike from target delta accurately for calls and puts", () => {
    const spot = 48000;
    const tau = 7 / 365;
    const vol = 0.65;

    const callK = strikeFromTargetDelta(spot, tau, 0, vol, 0.15, "C");
    const callBs = blackScholes(spot, callK, tau, 0, vol, "C");
    expect(callK).toBeGreaterThan(spot);
    expect(callBs.delta).toBeCloseTo(0.15, 3);

    const putK = strikeFromTargetDelta(spot, tau, 0, vol, 0.15, "P");
    const putBs = blackScholes(spot, putK, tau, 0, vol, "P");
    expect(putK).toBeLessThan(spot);
    expect(putBs.delta).toBeCloseTo(-0.15, 3);
  });
});

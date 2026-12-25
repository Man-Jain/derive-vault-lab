export interface BSResult {
  price: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
}

/** Standard normal PDF */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, max error < 7.5e-8) */
export function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf =
    1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * erf);
}

/** Inverse standard normal CDF (Acklam's approximation) */
export function normInv(p: number): number {
  const clamped = Math.max(1e-9, Math.min(1 - 1e-9, p));
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (clamped < pLow) {
    const q = Math.sqrt(-2 * Math.log(clamped));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

/** Black-Scholes European option pricing & Greeks */
export function blackScholes(
  spot: number,
  strike: number,
  tauYears: number,
  rate: number,
  vol: number,
  type: "C" | "P"
): BSResult {
  if (tauYears <= 1e-8 || vol <= 1e-8) {
    const intrinsic = type === "C" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta =
      type === "C" ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, vega: 0, theta: 0 };
  }

  const sqrtT = Math.sqrt(tauYears);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * vol * vol) * tauYears) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  const df = Math.exp(-rate * tauYears);
  const pdfD1 = normPdf(d1);

  if (type === "C") {
    const nd1 = normCdf(d1);
    const nd2 = normCdf(d2);
    const price = Math.max(0, spot * nd1 - strike * df * nd2);
    const gamma = pdfD1 / (spot * vol * sqrtT);
    const vega = spot * pdfD1 * sqrtT;
    const theta =
      (-spot * pdfD1 * vol) / (2 * sqrtT) - rate * strike * df * nd2;
    return { price, delta: nd1, gamma, vega, theta: theta / 365 };
  } else {
    const nNegD1 = normCdf(-d1);
    const nNegD2 = normCdf(-d2);
    const price = Math.max(0, strike * df * nNegD2 - spot * nNegD1);
    const gamma = pdfD1 / (spot * vol * sqrtT);
    const vega = spot * pdfD1 * sqrtT;
    const theta =
      (-spot * pdfD1 * vol) / (2 * sqrtT) + rate * strike * df * nNegD2;
    return { price, delta: nd1MinusOne(d1), gamma, vega, theta: theta / 365 };
  }
}

function nd1MinusOne(d1: number): number {
  return normCdf(d1) - 1;
}

/**
 * Newton-Raphson + bisection fallback Implied Volatility solver.
 * Used to invert historical Derive mark/trade prices back to real market IV.
 */
export function solveImpliedVol(
  marketPrice: number,
  spot: number,
  strike: number,
  tauYears: number,
  rate: number,
  type: "C" | "P"
): number | null {
  if (!(marketPrice > 0) || !(spot > 0) || !(strike > 0) || !(tauYears > 1e-6)) {
    return null;
  }
  const df = Math.exp(-rate * tauYears);
  const intrinsic =
    type === "C" ? Math.max(0, spot - strike * df) : Math.max(0, strike * df - spot);
  if (marketPrice <= intrinsic + 1e-8) return null;

  let lo = 0.01;
  let hi = 5.0;
  let vol = 0.6;

  for (let iter = 0; iter < 40; iter++) {
    const bs = blackScholes(spot, strike, tauYears, rate, vol, type);
    const diff = bs.price - marketPrice;
    if (Math.abs(diff) < 1e-6 * Math.max(1, spot * 0.001)) {
      return vol;
    }
    if (diff > 0) {
      hi = Math.min(hi, vol);
    } else {
      lo = Math.max(lo, vol);
    }

    if (bs.vega > 1e-8) {
      const next = vol - diff / bs.vega;
      if (next > lo && next < hi) {
        vol = next;
        continue;
      }
    }
    vol = 0.5 * (lo + hi);
  }
  return vol;
}

/**
 * Given target absolute delta (e.g. 0.15 for a 15-delta Call or -15-delta Put),
 * solves exact strike K analytically under Black-Scholes.
 */
export function strikeFromTargetDelta(
  spot: number,
  tauYears: number,
  rate: number,
  vol: number,
  absDelta: number,
  type: "C" | "P"
): number {
  const clampedDelta = Math.max(0.02, Math.min(0.49, absDelta));
  const sqrtT = Math.sqrt(Math.max(1e-6, tauYears));
  const d1 = type === "C" ? normInv(clampedDelta) : normInv(1 - clampedDelta);
  // d1 = (ln(S/K) + (r + 0.5*v^2)*T) / (v*sqrt(T))
  // => ln(K) = ln(S) + (r + 0.5*v^2)*T - d1 * v * sqrt(T)
  const lnK = Math.log(spot) + (rate + 0.5 * vol * vol) * tauYears - d1 * vol * sqrtT;
  return Math.exp(lnK);
}

/** Round strike to realistic exchange grid increments */
export function roundStrike(strike: number, step: number): number {
  if (!(step > 0)) return strike;
  return Math.max(step, Math.round(strike / step) * step);
}

/** Compensated mean for signed measurements. Callers decide which values are eligible. */
export function stableMean(values: readonly number[]): number | null {
  if (!values.length) return null;
  let magnitude = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) return null;
    magnitude = Math.max(magnitude, Math.abs(value));
  }
  // Scale by an exact power of two only when the intermediate sum might overflow.
  const scale = magnitude >= Number.MAX_VALUE / values.length ? 2 ** Math.ceil(Math.log2(values.length)) : 1;
  const partials: number[] = [];
  for (const value of values) {
    let sum = value / scale;
    let retained = 0;
    for (let index = 0; index < partials.length; index++) {
      let addend = partials[index];
      if (Math.abs(sum) < Math.abs(addend)) [addend, sum] = [sum, addend];
      const high = sum + addend;
      const low = addend - (high - sum);
      if (low !== 0) partials[retained++] = low;
      sum = high;
    }
    partials[retained] = sum;
    partials.length = retained + 1;
  }
  const mean = partials.reduce((sum, value) => sum + value, 0) / values.length * scale;
  return Number.isFinite(mean) ? mean : null;
}

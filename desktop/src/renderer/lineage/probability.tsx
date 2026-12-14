export function probabilityValue(value: number | null, label: string) {
  if (value === null) return "unavailable";
  const exact = Object.is(value, -0) ? "-0" : String(value);
  return <data value={exact} title={`${label} (full precision): ${exact}`}>{Number(value.toPrecision(4))}</data>;
}

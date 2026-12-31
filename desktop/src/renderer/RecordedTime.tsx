export function RecordedTime({ value, compact = false }: { value: string; compact?: boolean }): React.JSX.Element {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? <time dateTime={value} title={value}>{date.toLocaleString(undefined, compact
      ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" } : undefined)}</time>
    : <span>Time unavailable</span>;
}

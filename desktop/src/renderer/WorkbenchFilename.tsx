/** Preserve a recognisable basename and extension in a narrow rail or title. */
export function WorkbenchFilename({ name, showTitle = true }: { name: string; showTitle?: boolean }) {
  const parts = /^(.+?)( \(series \d+\))$/.exec(name)
    ?? (name.length > 22 && /^(.+?)([^./]{1,5}(?:\.ome)?\.[a-z0-9]{1,8})$/i.exec(name));
  return <span className="workbench-filename" title={showTitle ? name : undefined}>{parts
    ? <><span className="workbench-filename-stem">{parts[1]}</span><span className="workbench-filename-suffix">{parts[2]}</span></>
    : name}</span>;
}

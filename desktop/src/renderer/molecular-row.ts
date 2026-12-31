// Preserve the exact key for lookups. Quote edge spaces that would look like padding.
export function displayMolecularId(id: string) {
  return id.trim() !== id || id.includes('"') ? JSON.stringify(id) : id;
}

/** Keep the selected measurement clear of the sticky sort controls as its list shrinks.
 * Scroll only this list, never the surrounding tissue window or the page.
 */
export function keepMolecularRowVisible(row: HTMLButtonElement | null) {
  const list = row?.parentElement;
  if (!row || !list) return;
  const reveal = () => {
    const bounds = list.getBoundingClientRect();
    const top = list.firstElementChild?.getBoundingClientRect().bottom ?? bounds.top;
    const item = row.getBoundingClientRect();
    if (item.top < top) list.scrollTop += item.top - top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  };
  reveal();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(reveal);
  observer.observe(list);
  return () => observer.disconnect();
}

/** Bring `item` into view by scrolling `list` only, never the page. */
export function scrollWithin(list: Element | null | undefined, item: Element | null | undefined): void {
  if (!list || !item) return;
  const box = list.getBoundingClientRect(), row = item.getBoundingClientRect();
  if (row.top < box.top) list.scrollTop -= box.top - row.top;
  else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
}

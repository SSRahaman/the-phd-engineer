/**
 * For the `ref` of a form that opens inside a page: the keyboard goes on in its first field, and the window follows it.
 *
 * >>> WHY: the form that connects a project opens below the services of a product. With six of them it was out of
 * sight, and the button seemed to do nothing (#card1611).
 * >>> RULE: give it to `ref` as it is. React calls a new function again after each letter.
 */
export const startHere = (form: HTMLElement | null): void => form?.querySelector<HTMLElement>('[role="combobox"], input')?.focus();

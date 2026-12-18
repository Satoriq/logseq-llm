/** Joins a required CSS class with the enabled state classes. */
export function classNames(base: string, states: Readonly<Record<string, boolean>>): string {
  return [base, ...Object.entries(states).flatMap(([className, enabled]) => (enabled ? [className] : []))].join(' ');
}

/** Composer model label; initials-only mode shows the uppercased first character (e.g. `deepseek-v4.1-flash` → `D`). */
export function modelChipLabel(modelId: string, initialsOnly: boolean): string {
  if (!initialsOnly) return modelId;
  const first = Array.from(modelId)[0];
  return first ? first.toUpperCase() : modelId;
}

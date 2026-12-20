export function readObject(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `${label} must be an object. Use named options and values.`,
    );
  }
  return value as Record<string, unknown>;
}

export function validateKeys(
  options: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(options).find((key) => !allowed.includes(key));
  if (unknown !== undefined) {
    throw new Error(
      `Unknown option ${label}.${unknown}. Use one of ${allowed.join(', ')}.`,
    );
  }
}

export function readString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error(`${label} must be a nonblank string.`);
  }
  return value;
}

export function readChoice<const T extends string>(
  value: unknown,
  choices: readonly T[],
  label: string,
): T {
  const match = choices.find((choice) => choice === value);
  if (match === undefined) {
    throw new Error(`${label} must be one of ${choices.join(', ')}.`);
  }
  return match;
}

export function readStringList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array of strings.`);
  }
  return value.map((entry: unknown, index) =>
    readString(entry, `${label}[${index}]`),
  );
}

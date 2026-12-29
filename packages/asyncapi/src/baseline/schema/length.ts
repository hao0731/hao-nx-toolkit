export const stringKeywords = ['minLength', 'maxLength'] as const;

export function validCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  );
}

export function range(
  schema: Record<string, unknown>,
  minKey: string,
  maxKey: string,
) {
  return {
    min: typeof schema[minKey] === 'number' ? schema[minKey] : 0,
    max: typeof schema[maxKey] === 'number' ? schema[maxKey] : Infinity,
  };
}

export function rangeSubset(
  source: { min: number; max: number },
  target: { min: number; max: number },
): boolean {
  return (
    source.min > source.max ||
    (target.min <= source.min && source.max <= target.max)
  );
}

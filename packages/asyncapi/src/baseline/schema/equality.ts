type SchemaValue = Record<string, unknown>;

function isObject(value: unknown): value is SchemaValue {
  return value !== null && typeof value === 'object';
}

/** Prove equality of JSON values without recursing through references. */
export function schemaValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  const pending: Array<[unknown, unknown]> = [[left, right]];
  const seen = new WeakMap<SchemaValue, WeakSet<SchemaValue>>();
  let remaining = 8192;

  while (pending.length) {
    const pair = pending.pop();
    if (!pair) break;
    const [before, after] = pair;
    if (Object.is(before, after)) continue;
    if (!isObject(before) || !isObject(after)) return false;
    if (seen.get(before)?.has(after)) continue;

    const prototype: unknown = Object.getPrototypeOf(before);
    if (prototype !== Object.getPrototypeOf(after)) return false;
    if (Array.isArray(before)) {
      if (!Array.isArray(after) || before.length !== after.length) return false;
    } else if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
    const keys = Object.keys(before);
    remaining -= keys.length + 1;
    if (remaining < 0 || keys.length !== Object.keys(after).length)
      return false;

    const partners = seen.get(before) ?? new WeakSet<SchemaValue>();
    partners.add(after);
    seen.set(before, partners);
    for (const key of keys) {
      if (!Object.hasOwn(after, key)) return false;
      pending.push([before[key], after[key]]);
    }
  }
  return true;
}

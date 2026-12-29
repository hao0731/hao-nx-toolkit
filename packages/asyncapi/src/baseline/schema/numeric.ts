type Fraction = { numerator: bigint; denominator: bigint };
type Bound = { value: Fraction; exclusive: boolean };

interface NumericSet {
  lower?: Bound;
  upper?: Bound;
  step?: Fraction;
  fractional: boolean;
}

export const numericKeywords = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
] as const;

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

function fraction(numerator: bigint, denominator = 1n): Fraction {
  const common = gcd(numerator, denominator);
  return { numerator: numerator / common, denominator: denominator / common };
}

// Normalize the decimal represented by the parsed JSON number. Integer
// arithmetic keeps e.g. 0.3 on the 0.1 lattice without an arbitrary epsilon.
function decimal(value: number): Fraction {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const [integer, digits = ''] = coefficient.split('.');
  const scale = Number(exponent) - digits.length;
  const significand = BigInt(integer + digits);
  return scale >= 0
    ? fraction(significand * 10n ** BigInt(scale))
    : fraction(significand, 10n ** BigInt(-scale));
}

function compare(a: Fraction, b: Fraction): bigint {
  return a.numerator * b.denominator - b.numerator * a.denominator;
}

function stricter(a: Bound | undefined, b: Bound, lower: boolean): Bound {
  if (!a) return b;
  const order = compare(a.value, b.value);
  if (order === 0n)
    return { value: a.value, exclusive: a.exclusive || b.exclusive };
  return order > 0n === lower ? a : b;
}

function bound(
  inclusive: unknown,
  exclusive: unknown,
  lower: boolean,
): Bound | undefined {
  const included =
    typeof inclusive === 'number'
      ? { value: decimal(inclusive), exclusive: false }
      : undefined;
  return typeof exclusive === 'number'
    ? stricter(included, { value: decimal(exclusive), exclusive: true }, lower)
    : included;
}

export function numericSet(
  schema: Record<string, unknown>,
  kind: 'integer' | 'fractional',
): NumericSet {
  const step =
    typeof schema.multipleOf === 'number'
      ? decimal(schema.multipleOf)
      : undefined;
  return {
    lower: bound(schema.minimum, schema.exclusiveMinimum, true),
    upper: bound(schema.maximum, schema.exclusiveMaximum, false),
    step: kind === 'integer' ? fraction(step?.numerator ?? 1n) : step,
    fractional: kind === 'fractional',
  };
}

function floorDiv(value: bigint, divisor: bigint): bigint {
  return value / divisor - (value % divisor < 0n ? 1n : 0n);
}

function ceilDiv(value: bigint, divisor: bigint): bigint {
  return -floorDiv(-value, divisor);
}

function scaledLimit(boundary: Bound, step: Fraction, lower: boolean): bigint {
  const a = boundary.value.numerator * step.denominator;
  const b = boundary.value.denominator * step.numerator;
  return lower
    ? boundary.exclusive
      ? floorDiv(a, b) + 1n
      : ceilDiv(a, b)
    : boundary.exclusive
      ? ceilDiv(a, b) - 1n
      : floorDiv(a, b);
}

function multiplesBetween(min: bigint, max: bigint, divisor: bigint): bigint {
  return floorDiv(max, divisor) - floorDiv(min - 1n, divisor);
}

function hasLatticeValue(
  set: NumericSet,
  step: Fraction,
  excludedStep?: Fraction,
): boolean {
  const integerIndex = set.fractional ? step.denominator : undefined;
  const excludedIndex =
    excludedStep &&
    fraction(
      step.numerator * excludedStep.denominator,
      step.denominator * excludedStep.numerator,
    ).denominator;
  if (integerIndex === 1n || excludedIndex === 1n) return false;
  if (!set.lower || !set.upper) return true;
  const min = scaledLimit(set.lower, step, true);
  const max = scaledLimit(set.upper, step, false);
  if (max < min) return false;
  let count = max - min + 1n;
  if (integerIndex) count -= multiplesBetween(min, max, integerIndex);
  if (excludedIndex) count -= multiplesBetween(min, max, excludedIndex);
  if (integerIndex && excludedIndex) {
    const both =
      (integerIndex * excludedIndex) / gcd(integerIndex, excludedIndex);
    count += multiplesBetween(min, max, both);
  }
  return count > 0n;
}

export function numericHasValue(
  set: NumericSet,
  excludedStep?: Fraction,
): boolean {
  if (set.step) return hasLatticeValue(set, set.step, excludedStep);
  if (!set.lower || !set.upper) return true;
  const order = compare(set.lower.value, set.upper.value);
  if (order !== 0n) return order < 0n;
  return (
    !set.lower.exclusive &&
    !set.upper.exclusive &&
    acceptsNumber(set, set.lower.value) &&
    (!excludedStep || !isMultiple(set.lower.value, excludedStep))
  );
}

function isMultiple(value: Fraction, step: Fraction): boolean {
  return (
    (value.numerator * step.denominator) %
      (value.denominator * step.numerator) ===
    0n
  );
}

function satisfiesBound(
  value: Fraction,
  bound: Bound | undefined,
  lower: boolean,
): boolean {
  if (!bound) return true;
  const order = compare(value, bound.value);
  return order === 0n ? !bound.exclusive : order > 0n === lower;
}

function acceptsNumber(set: NumericSet, value: Fraction): boolean {
  return (
    !(set.fractional && value.denominator === 1n) &&
    satisfiesBound(value, set.lower, true) &&
    satisfiesBound(value, set.upper, false) &&
    (!set.step || isMultiple(value, set.step))
  );
}

export function numericContains(set: NumericSet, value: number): boolean {
  return acceptsNumber(set, decimal(value));
}

export function numericSubset(source: NumericSet, target: NumericSet): boolean {
  if (
    target.lower &&
    numericHasValue({
      ...source,
      upper: stricter(
        source.upper,
        { ...target.lower, exclusive: !target.lower.exclusive },
        false,
      ),
    })
  )
    return false;
  if (
    target.upper &&
    numericHasValue({
      ...source,
      lower: stricter(
        source.lower,
        { ...target.upper, exclusive: !target.upper.exclusive },
        true,
      ),
    })
  )
    return false;
  return !target.step || !numericHasValue(source, target.step);
}

export function validNumericConstraints(
  schema: Record<string, unknown>,
): boolean {
  return numericKeywords.every((key) => {
    const value = schema[key];
    return (
      value === undefined ||
      (typeof value === 'number' &&
        Number.isFinite(value) &&
        (key !== 'multipleOf' || value > 0))
    );
  });
}

export function numericCardinality(set: NumericSet): number {
  if (!numericHasValue(set)) return 0;
  if (!set.lower || !set.upper) return Infinity;
  if (!set.step)
    return compare(set.lower.value, set.upper.value) === 0n ? 1 : Infinity;
  const min = scaledLimit(set.lower, set.step, true);
  const max = scaledLimit(set.upper, set.step, false);
  const count =
    max -
    min +
    1n -
    (set.fractional ? multiplesBetween(min, max, set.step.denominator) : 0n);
  return count <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(count) : Infinity;
}

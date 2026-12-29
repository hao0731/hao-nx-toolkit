import {
  compareCompositionAlternatives,
  compareRequiredProperty,
  compareSourceValue,
  type PayloadCompatibility,
} from './payload-analyzer';
import {
  isComponentMembershipChange,
  type PayloadReferenceDocuments,
} from './payload-references';
import { pointer, pointerSegment } from './pointer';
import type { ChangeObservation } from './semantic/preview';
import {
  counterexampleEvidence,
  type CounterexampleEvidence,
} from './witness/counterexample';

type Document = Record<string, unknown>;

export function within(path: string, parent: string) {
  return path === parent || path.startsWith(parent + '/');
}

function pathSegments(path: string) {
  return path ? path.slice(1).split('/').map(pointerSegment) : [];
}

export function valueAt(value: unknown, path: string) {
  return pathSegments(path).reduce<unknown>(
    (parent, key) =>
      parent && typeof parent === 'object' && Object.hasOwn(parent, key)
        ? (parent as Document)[key]
        : undefined,
    value,
  );
}

function replaceAt(
  document: unknown,
  [key, ...rest]: string[],
  value: unknown,
): unknown {
  if (key === undefined) return value;
  const parent = document as Document;
  return { ...parent, [key]: replaceAt(parent[key], rest, value) };
}

interface Remainder {
  result: PayloadCompatibility;
  reason: string;
  evidence?: CounterexampleEvidence;
}

function scopedSlot(path: string, slot: string, scopes: readonly string[]) {
  return scopes.some((scope) => within(path + pointer(slot), scope));
}

function projectedEvidence(
  { before, after, direction, verdict }: ChangeObservation,
  side: 'before' | 'after',
  members: unknown[],
): CounterexampleEvidence {
  const { path } = verdict;
  const evidence = counterexampleEvidence(
    side === 'before' ? replaceAt(before, pathSegments(path), members) : before,
    side === 'after' ? replaceAt(after, pathSegments(path), members) : after,
    direction,
    verdict,
  );
  return {
    ...evidence,
    changedConstraint: {
      before: valueAt(before, path),
      after: valueAt(after, path),
    },
  };
}

function valueSetRemainder(
  observation: ChangeObservation,
  scopes: readonly string[],
): Remainder | undefined {
  const { before, after, direction, verdict } = observation;
  const { path, ruleId, result } = verdict;
  const keyword = pathSegments(path).at(-1);
  if (
    !direction ||
    result !== 'incompatible' ||
    (keyword !== 'enum' && keyword !== 'type') ||
    (ruleId !== `payload-${keyword}-changed` &&
      ruleId !== `message-headers-${keyword}-changed` &&
      ruleId !== `kafka-key-${keyword}-changed`)
  )
    return undefined;
  const source = direction === 'send' ? after : before;
  const target = direction === 'send' ? before : after;
  const permitted = valueAt(source, path);
  const accepted = valueAt(target, path);
  if (!Array.isArray(permitted)) return undefined;
  const sourceSchema = valueAt(source, path.slice(0, -(keyword.length + 1)));
  const uncovered = permitted
    .filter((_, index) => !scopedSlot(path, String(index), scopes))
    .map((member) => ({
      member,
      result: compareSourceValue(sourceSchema, keyword, member, accepted),
    }));
  const rejected = uncovered
    .filter(({ result }) => result === 'incompatible')
    .map(({ member }) => member);
  if (!rejected.length)
    return uncovered.some(({ result }) => result === 'unknown')
      ? undefined
      : {
          result: 'compatible',
          reason: `Every uncovered ${keyword} alternative is compatible.`,
        };

  // Enum order can guide witness construction without changing the source
  // set. Type alternatives must be restricted to avoid an overridden type.
  const witnessMembers =
    keyword === 'enum' ? [...new Set([...rejected, ...permitted])] : rejected;
  return {
    result: 'incompatible',
    reason: `A value admitted by an uncovered ${keyword} alternative is rejected.`,
    evidence: projectedEvidence(
      observation,
      direction === 'send' ? 'after' : 'before',
      witnessMembers,
    ),
  };
}

function requiredRemainder(
  observation: ChangeObservation,
  scopes: readonly string[],
): Remainder | undefined {
  const { before, after, direction, verdict } = observation;
  const { path, ruleId, result } = verdict;
  if (
    !direction ||
    result !== 'incompatible' ||
    !/^(payload|message-headers|kafka-key)-required-changed$/.test(ruleId)
  )
    return undefined;
  const source = direction === 'send' ? after : before;
  const target = direction === 'send' ? before : after;
  const required = valueAt(target, path);
  if (
    !Array.isArray(required) ||
    !required.every((name) => typeof name === 'string')
  )
    return undefined;
  const sourceSchema = valueAt(source, path.slice(0, -'/required'.length));
  const uncovered = required
    .filter((_, index) => !scopedSlot(path, String(index), scopes))
    .map((name) => ({
      name,
      result: compareRequiredProperty(sourceSchema, name),
    }));
  const omissions = uncovered
    .filter(({ result }) => result === 'incompatible')
    .map(({ name }) => name);
  if (!omissions.length)
    return uncovered.some(({ result }) => result === 'unknown')
      ? undefined
      : {
          result: 'compatible',
          reason:
            'All uncovered required properties are already required by the source constraints.',
        };
  return {
    result: 'incompatible',
    reason: `An accepted value can omit an uncovered required property (${omissions.map((name) => JSON.stringify(name)).join(', ')}).`,
    evidence: projectedEvidence(
      observation,
      direction === 'send' ? 'before' : 'after',
      omissions,
    ),
  };
}

export function schemaOverrideCoverage(
  { before, after, direction, paths, verdict }: ChangeObservation,
  overrides: ChangeObservation['native'],
  references: PayloadReferenceDocuments,
): { scopes: string[]; replacement?: Remainder } {
  const sourceAction = direction === 'send' ? 'add' : 'remove';
  const source = direction === 'send' ? after : before;
  const scopes: string[] = [];
  const opposite: string[] = [];
  for (const { edit, scopedPaths } of overrides) {
    const counterpart =
      direction !== undefined &&
      edit.action !== sourceAction &&
      isComponentMembershipChange(
        references,
        'schemas',
        edit.path,
        edit.action,
      );
    for (const path of scopedPaths) {
      // A removed or added definition covers its own side. The source
      // occurrence can now refer to an existing, new, or inline schema.
      const destination =
        counterpart && valueAt(source, path) !== undefined ? opposite : scopes;
      destination.push(path);
    }
  }

  const independent =
    verdict.result === 'incompatible' &&
    paths.every(
      (path) =>
        opposite.some((scope) => within(path, scope)) &&
        !scopes.some((scope) => within(path, scope) || within(scope, path)),
    );
  return {
    scopes,
    ...(independent && {
      replacement: {
        result: 'incompatible',
        reason: `The source schema at this reference changed outside the explicit override. ${verdict.reason}`,
      },
    }),
  };
}

export function schemaRemainder(
  observation: ChangeObservation,
  sourceScopes: readonly string[],
  targetScopes: readonly string[],
): Remainder | undefined {
  return (
    valueSetRemainder(observation, sourceScopes) ??
    requiredRemainder(observation, targetScopes) ??
    compositionRemainder(observation, sourceScopes)
  );
}

export function selectionRemainder(
  { before, after, direction, verdict }: ChangeObservation,
  sourceScopes: readonly string[],
  targetScopes: readonly string[],
  checkUnresolved: boolean,
): Remainder | undefined {
  if (
    verdict.ruleId !== 'operation-message-selection' ||
    (verdict.result !== 'incompatible' &&
      !(checkUnresolved && verdict.result === 'unknown')) ||
    !direction ||
    !before ||
    typeof before !== 'object' ||
    !after ||
    typeof after !== 'object'
  )
    return undefined;
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  const changesOn = (
    members: object,
    other: object,
    scopes: readonly string[],
  ) => {
    const retained = new Set(Object.values(other));
    return Object.entries(members)
      .filter(([, identity]) => !retained.has(identity))
      .map(([slot]) => scopedSlot('', slot, scopes));
  };
  const coverage = [
    ...changesOn(source, target, sourceScopes),
    ...(verdict.result === 'unknown'
      ? changesOn(target, source, targetScopes)
      : []),
  ];
  if (!coverage.length) return undefined;
  const uncovered = coverage.includes(false);
  return uncovered
    ? {
        result: verdict.result,
        reason:
          verdict.result === 'unknown'
            ? 'The compatibility of a message outside the explicitly overridden paths could not be established.'
            : 'A distinct message outside the explicitly overridden paths changed the selection in the incompatible direction.',
      }
    : {
        result: 'compatible',
        reason:
          'Every relevant message change is covered by an explicit override.',
      };
}

function compositionRemainder(
  { before, after, direction, paths, verdict }: ChangeObservation,
  scopes: readonly string[],
): Remainder | undefined {
  const { path, ruleId, result } = verdict;
  const keyword = pathSegments(path).at(-1);
  if (
    !direction ||
    result !== 'incompatible' ||
    !/^(payload|message-headers|kafka-key)-composition-changed$/.test(ruleId) ||
    (keyword !== 'oneOf' && keyword !== 'anyOf') ||
    paths.length !== 1 ||
    paths[0] !== path
  )
    return undefined;
  const parent = path.slice(0, -(keyword.length + 1));
  const previous = valueAt(before, parent);
  const current = valueAt(after, parent);
  const [source, target] =
    direction === 'send' ? [current, previous] : [previous, current];
  let partialBranch = false;
  const remainder = compareCompositionAlternatives(
    keyword,
    source,
    target,
    (index) => {
      const branch = path + pointer(String(index));
      if (scopes.some((scope) => within(branch, scope))) return false;
      if (!scopes.some((scope) => within(scope, branch))) return true;
      partialBranch = true;
      return false;
    },
  );
  if (remainder === 'incompatible') {
    return {
      result: 'incompatible',
      reason: `A ${keyword} branch outside the explicitly overridden paths is incompatible.`,
    };
  }
  if (remainder === 'compatible' && !partialBranch) {
    return {
      result: 'compatible',
      reason: `The ${keyword} branches outside the explicitly overridden paths are compatible.`,
    };
  }
  return undefined;
}

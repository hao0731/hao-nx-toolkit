import type { ComparisonBundle } from '../bundle';
import { record } from '../messages/uses';
import type { PayloadDirection, PayloadFinding } from '../payload-analyzer';
import type { NativePayloadEdit } from '../payload-reconcile';
import { referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import { schemaValuesEqual } from '../schema/equality';
import { pathsOverlap, type ChangeObservation } from '../semantic/preview';

export type Route = {
  operation: string;
  reply: boolean;
  direction: PayloadDirection;
  channel: string;
  address: unknown;
  message: string;
};

export type Source = { bundle: ComparisonBundle; origins: string[][] };
type BindingValues = [unknown, unknown];

function changedFields(
  path: string,
  [before, after]: BindingValues,
  nested: readonly string[] = [],
): { path: string; values: BindingValues }[] {
  if (schemaValuesEqual(before, after)) return [];
  const oldFields = record(before);
  const fields = record(after);
  if (!oldFields || !fields) return [{ path, values: [before, after] }];
  return [
    ...new Set([...Object.keys(oldFields), ...Object.keys(fields)]),
  ].flatMap((name) => {
    const fieldPath = path + pointer(name);
    const values: BindingValues = [oldFields[name], fields[name]];
    if (nested.includes(name)) return changedFields(fieldPath, values);
    return schemaValuesEqual(...values) ? [] : [{ path: fieldPath, values }];
  });
}

export function unsupportedBindingChanges(
  route: Route,
  sources: [Source, Source],
  [before, after]: BindingValues,
  supportedPaths: readonly string[],
  native: readonly NativePayloadEdit[],
) {
  const oldBindings = record(before) ?? {};
  const bindings = record(after) ?? {};
  return [
    ...new Set([...Object.keys(oldBindings), ...Object.keys(bindings)]),
  ].flatMap((protocol) => {
    const label =
      protocol === 'amqp' ? 'AMQP' : protocol === 'kafka' ? 'Kafka' : protocol;
    return changedFields(
      '/bindings' + pointer(protocol),
      [oldBindings[protocol], bindings[protocol]],
      protocol === 'amqp' ? ['exchange', 'queue'] : [],
    )
      .filter(({ path }) => !supportedPaths.includes(path))
      .map(({ path, values }) =>
        observation(
          route,
          sources,
          path,
          values,
          {
            result: 'unknown',
            path: '',
            coveredPaths: [''],
            ruleId: 'binding-semantics-unsupported',
            reason: `${label} binding change at ${path} is outside the supported static comparison.`,
          },
          native,
        ),
      );
  });
}

export function observation(
  route: Route,
  sources: [Source, Source],
  suffix: string,
  [before, after]: [unknown, unknown],
  verdict: PayloadFinding,
  native: readonly NativePayloadEdit[],
): ChangeObservation {
  const payloadPath = sources[1].origins[0].map(pointer).join('') + suffix;
  const paths = verdict.coveredPaths.length
    ? verdict.coveredPaths
    : [verdict.path];
  // Native edits at a component used by just one side can be unrelated to
  // the route's effective change. Only stable aliases can supply overrides.
  const stableAliases = (path: string) => {
    const [older, newer] = sources.map(
      ({ bundle, origins }) =>
        new Set(
          origins.flatMap((origin) =>
            referencePaths(bundle.references, origin, suffix + path),
          ),
        ),
    );
    return [...older].filter((alias) => newer.has(alias));
  };
  const aliases = stableAliases('');
  const constraintAliases = new Map(
    paths.flatMap((path) =>
      stableAliases(path).map((alias) => [alias, path] as const),
    ),
  );
  const parentAction = route.direction === 'send' ? 'receive' : 'send';
  const exchange = route.reply
    ? `reply in the ${route.direction} direction of ${parentAction} operation`
    : `${route.direction} operation`;
  return {
    operation: route.operation,
    reply: route.reply,
    direction: route.direction,
    message: route.message,
    payloadPath,
    reportPath: payloadPath + verdict.path,
    before,
    after,
    paths,
    representationOnly: false,
    verdict: {
      ...verdict,
      reason:
        verdict.reason +
        ` Route "${String(route.address ?? route.channel)}" (${exchange} "${route.operation}").`,
    },
    native: native.flatMap((edit) => {
      const relative = aliases
        .filter(
          (alias) => edit.path === alias || edit.path.startsWith(alias + '/'),
        )
        .map((alias) => edit.path.slice(alias.length))
        .filter((path) =>
          paths.some((constraint) => pathsOverlap(path, constraint)),
        );
      const constraint = constraintAliases.get(edit.path);
      if (constraint !== undefined) relative.push(constraint);
      return relative.length
        ? [{ edit, applicable: true, scopedPaths: [...new Set(relative)] }]
        : [];
    }),
  };
}

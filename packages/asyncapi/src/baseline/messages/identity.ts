import type { ResolvedOperation } from './uses';

type IdentitySource = ReadonlyMap<string, string | undefined>;

function namesByIdentity(identities: IdentitySource) {
  const result = new Map<string, string[]>();
  for (const [name, identity] of identities) {
    if (identity === undefined) continue;
    const names = result.get(identity) ?? [];
    names.push(name);
    result.set(identity, names);
  }
  return result;
}

export function matchUniqueMessageIdentities(
  previous: IdentitySource,
  current: IdentitySource,
) {
  const oldNames = namesByIdentity(previous);
  const newNames = namesByIdentity(current);
  const matches = new Map<string, string>();
  for (const [identity, names] of newNames) {
    const old = oldNames.get(identity);
    if (names.length !== 1 || old?.length !== 1) continue;
    matches.set(names[0], old[0]);
  }
  return matches;
}

export function matchMessageIdentities(
  previous: IdentitySource,
  current: IdentitySource,
) {
  const matches = matchUniqueMessageIdentities(previous, current);
  const matchedOldNames = new Set(matches.values());
  for (const name of current.keys()) {
    if (!matches.has(name) && previous.has(name) && !matchedOldNames.has(name))
      matches.set(name, name);
  }
  return matches;
}

export function* matchedMessages(
  before: ResolvedOperation,
  after: ResolvedOperation,
) {
  function selected(use: ResolvedOperation) {
    const names = use.selection
      ? new Set(
          use.selection.flatMap(({ names }) =>
            names.length === 1 ? names : [],
          ),
        )
      : undefined;
    return new Map(
      use.messages.filter(
        ([name, definition]) => definition && (!names || names.has(name)),
      ),
    );
  }

  const previous = selected(before);
  const current = selected(after);
  const identities = (use: ResolvedOperation, names: Iterable<string>) =>
    new Map([...names].map((name) => [name, use.messageIdentities.get(name)]));
  const matches = matchMessageIdentities(
    identities(before, previous.keys()),
    identities(after, current.keys()),
  );
  for (const [name, oldName] of matches) {
    const oldDefinition = previous.get(oldName);
    const definition = current.get(name);
    if (oldDefinition && definition)
      yield { name, oldName, definition, oldDefinition };
  }
}

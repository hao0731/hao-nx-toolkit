const roles = {
  publisher: {
    action: 'send',
    interface: 'OrderEventPublisher',
    method: 'Publish',
  },
  handler: { action: 'receive', interface: 'OrderEventHandler', method: 'On' },
};

function resolve(document, value) {
  const seen = new Set();
  while (typeof value?.$ref === 'string') {
    const ref = value.$ref;
    if (!ref.startsWith('#/') || seen.has(ref)) {
      throw new Error('Unsupported or cyclic Go ports reference ' + ref + '.');
    }
    seen.add(ref);
    value = decodeURIComponent(ref.slice(2))
      .split('/')
      .reduce((current, part) => {
        const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
        return current && Object.hasOwn(current, key)
          ? current[key]
          : undefined;
      }, document);
    if (!value) throw new Error('Unresolved Go ports reference ' + ref + '.');
  }
  return value;
}

module.exports = function render(document, parameters) {
  const role = roles[parameters.role];
  const methods = new Map();
  for (const operation of Object.values(document.operations ?? {})) {
    const definition = resolve(document, operation);
    if (definition?.action !== role.action) continue;
    const channel = resolve(document, definition.channel);
    for (const messageRef of definition.messages ??
      Object.values(channel?.messages ?? {})) {
      const message = resolve(document, messageRef);
      const event = message?.name;
      const model = resolve(document, message?.payload)?.title ?? event;
      if (
        !/^[A-Z][A-Za-z0-9]*$/.test(event ?? '') ||
        !/^[A-Z][A-Za-z0-9]*$/.test(model ?? '')
      ) {
        throw new Error(
          'Go ports need an exported Go identifier for the message name and payload title.',
        );
      }
      if (methods.has(event))
        throw new Error('Duplicate Go ports message "' + event + '".');
      methods.set(event, model);
    }
  }
  if (!methods.size)
    throw new Error('No AsyncAPI messages for ' + role.action + ' operations.');
  const signatures = [...methods]
    .sort()
    .map(
      ([event, model]) =>
        '\t' +
        role.method +
        event +
        '(ctx context.Context, event models.' +
        model +
        ') error',
    );
  return {
    'ports.go': [
      'package ' + parameters.package,
      '',
      'import (',
      '\t"context"',
      '\tmodels ' + JSON.stringify(parameters.modelImport),
      ')',
      '',
      'type ' + role.interface + ' interface {',
      ...signatures,
      '}',
      '',
    ].join('\n'),
  };
};

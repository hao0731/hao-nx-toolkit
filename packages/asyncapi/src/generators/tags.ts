export function projectTags(value?: string): { tags?: string[] } {
  if (value === undefined) return {};
  if (typeof value !== 'string')
    throw new Error('Set --tags to a comma-separated list.');
  const tags = [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  return tags.length ? { tags } : {};
}

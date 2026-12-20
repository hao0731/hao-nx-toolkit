export function escapeOutputPath(path: string) {
  const escaped = path.replace(/[[\]{}()*?]/g, '[$&]').replace(/^!/, '{!}');
  return escaped.split('/')[0] === path.split('/')[0]
    ? escaped
    : './' + escaped;
}

export const pointer = (segment: string) =>
  '/' + segment.replaceAll('~', '~0').replaceAll('/', '~1');

export const pointerSegment = (segment: string) =>
  segment.replaceAll('~1', '/').replaceAll('~0', '~');

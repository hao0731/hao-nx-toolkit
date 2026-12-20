export function leadingGoTrivia(source: string): string {
  return /^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/u.exec(source)?.[0] ?? '';
}

export function goPackageName(source: string): string | undefined {
  const declaration = source.slice(leadingGoTrivia(source).length);
  const keyword = /^package(?![\p{L}\p{N}_])/u.exec(declaration);
  if (!keyword) return undefined;
  const afterKeyword = declaration.slice(keyword[0].length);
  return /^([\p{L}_][\p{L}\p{N}_]*)/u.exec(
    afterKeyword.slice(leadingGoTrivia(afterKeyword).length),
  )?.[1];
}

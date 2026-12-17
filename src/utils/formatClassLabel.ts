/** Formats the class name while avoiding a duplicated "Class" prefix. */
export function formatClassLabel(className?: string | null, section?: string | null): string {
  const normalizedClassName = className?.trim() ?? '';
  const label = /^(class|grade)\b/i.test(normalizedClassName)
    ? normalizedClassName
    : normalizedClassName
      ? `Class ${normalizedClassName}`
      : '';

  return [label, section?.trim() ? `(${section.trim()})` : ''].filter(Boolean).join(' ');
}

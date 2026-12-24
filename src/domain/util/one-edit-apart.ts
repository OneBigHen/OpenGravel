/** One edit apart: a letter wrong, missing, extra, or two swapped. */
export function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const left = a.slice(start, endA);
  const right = b.slice(start, endB);
  return left.length + right.length <= 1 || (left.length === 1 && right.length === 1)
    || (left.length === 2 && left[0] === right[1] && left[1] === right[0]);
}

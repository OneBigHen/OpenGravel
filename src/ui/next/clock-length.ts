/** `2:15` and `h`, or `45` and `min`: a length of time as one big number and its unit. */
export function clockLength(seconds: number): { readonly value: string; readonly unit: string } {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? { value: String(minutes), unit: "min" }
    : { value: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`, unit: "h" };
}

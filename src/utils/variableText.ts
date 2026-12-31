export function resolveVariableText(raw: string, serialNum: number, pad: number): string {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yyyy = String(now.getFullYear());
  const hh = String(now.getHours()).padStart(2, "0");
  const mi = String(now.getMinutes()).padStart(2, "0");
  return raw
    .replace(/\{date\}/g, `${dd}.${mm}.${yyyy}`)
    .replace(/\{time\}/g, `${hh}:${mi}`)
    .replace(/\{serial\}/g, String(serialNum).padStart(pad, "0"));
}

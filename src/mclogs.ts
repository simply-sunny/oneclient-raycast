/** Puts the text on mclo.gs, where anyone with the link can read it, and returns the link. */
export async function upload(content: string) {
  // mclo.gs would cut off the end, which is where a crash shows up.
  if (content.split("\n").length > 25_000 || Buffer.byteLength(content) > 10 * 1024 * 1024) {
    throw new Error("The log is too long for mclo.gs. Use Copy Log as File instead.");
  }
  const response = await fetch("https://api.mclo.gs/1/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(30_000),
  });
  const result = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!result.url) throw new Error(result.error ?? `mclo.gs answered with ${response.status}`);
  return result.url;
}

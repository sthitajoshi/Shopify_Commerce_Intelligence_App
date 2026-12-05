/**
 * Exponential backoff with "full jitter" (AWS architecture blog): delay = random(0, min(cap, base * 2^(attempt-1))).
 * Jitter prevents synchronized retry storms when many requests fail at once.
 */
export function backoffDelayMs(
  attempt: number,
  baseMs = 500,
  capMs = 15_000,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * ceiling);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

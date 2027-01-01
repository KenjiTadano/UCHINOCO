/** Only proven metadata-only recoveries are batched. Never call Vision here. */
type RecoveryWork = {
  stage: "semantic" | "intelligence";
  photo: { id: string };
  geometryRequired?: boolean;
};

export async function recoverAnalysisBatch<T extends RecoveryWork>(options: {
  first: T;
  next: () => Promise<T | null>;
  restore: (work: T) => Promise<boolean>;
  now?: () => number;
}): Promise<number> {
  const now = options.now ?? Date.now;
  const start = now();
  const seen = new Set<string>();
  let restored = 0;
  let work: T | null = options.first;
  while (work?.stage === "intelligence" && restored < 6 && now() - start < 20_000) {
    const key = work.photo.id + ":" + Boolean(work.geometryRequired);
    if (seen.has(key)) break;
    seen.add(key);
    if (!await options.restore(work)) break;
    restored++;
    if (restored >= 6 || now() - start >= 20_000) break;
    try { work = await options.next(); } catch { break; }
  }
  return restored;
}

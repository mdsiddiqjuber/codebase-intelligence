export async function processWithConcurrency<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>,
  concurrency: number
): Promise<R[]> {
  const results: R[] = new Array(items.length);

  let nextIndex = 0;
  let hasWorkerError = false;
  let workerError: unknown;

  async function runWorker() {
    while (true) {
      if (hasWorkerError) {
        return;
      }

      const currentIndex = nextIndex++;

      if (currentIndex >= items.length) {
        return;
      }

      try {
        results[currentIndex] = await worker(items[currentIndex]);
      } catch (error) {
        if (!hasWorkerError) {
          workerError = error;
          hasWorkerError = true;
        }
        return;
      }
    }
  }

  const workers = Array.from(
    {
      length: Math.min(concurrency, items.length),
    },
    () => runWorker()
  );

  await Promise.all(workers);

  if (hasWorkerError) {
    throw workerError;
  }

  return results;
}

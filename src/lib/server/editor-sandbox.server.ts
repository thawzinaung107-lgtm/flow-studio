export const MAX_CONCURRENT_SANDBOXES = 8;

let running = 0;
const waiting: Array<() => void> = [];

export function sandboxSlotsBusy(): boolean {
  return running >= MAX_CONCURRENT_SANDBOXES;
}

export function acquireSandboxSlot(): Promise<void> {
  if (!sandboxSlotsBusy()) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

export function releaseSandboxSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running = Math.max(0, running - 1);
}

/** A simulation that cannot get its graphics memory rejects with an error that carries this code. */
export const isOutOfMemory = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'out-of-memory';

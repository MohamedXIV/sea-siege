/** Initial launch retention policy. No live scheduling until validation and
 * explicit deployment review. Grace is measured from authoritative endedAtUs. */
export const RETENTION_RULES = {
  diagnosticGraceMs: 24 * 60 * 60 * 1000,
  maxRowsPerBatch: 64,
  nextBatchDelayMs: 1000,
} as const;

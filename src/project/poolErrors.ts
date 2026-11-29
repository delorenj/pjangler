import type { Pool } from 'pg';

/** pg emits errors on the pool when an idle client disconnects; without a listener Node exits. */
export function observeRegistryPoolErrors(pool: Pool): () => void {
  const onError = (error: Error) => {
    console.error('PJangler registry PostgreSQL idle client error:', error);
  };
  pool.on('error', onError);
  return () => pool.off('error', onError);
}

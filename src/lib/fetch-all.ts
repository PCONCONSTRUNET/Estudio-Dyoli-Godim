interface PageResult<T> {
  data: T[] | null;
  error: unknown;
}

/**
 * O Supabase devolve no máximo 1.000 linhas por consulta (mesmo com .limit maior).
 * Busca página por página para que totais financeiros não fiquem incompletos.
 * A consulta precisa ter ordenação estável (ex.: desempate por id).
 */
export async function fetchAllRows<T>(
  getPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  maxRows = 20000,
  pageSize = 1000,
): Promise<PageResult<T>> {
  const rows: T[] = [];
  while (rows.length < maxRows) {
    const { data, error } = await getPage(rows.length, rows.length + pageSize - 1);
    if (error) return { data: null, error };
    if (!data?.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

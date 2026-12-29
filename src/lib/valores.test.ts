import { describe, expect, it, vi } from "vitest";
import { fetchAllRows } from "./fetch-all";
import { distribuirPagamentos } from "./faturas";

describe("fetchAllRows", () => {
  it("junta todas as páginas além de 1.000 linhas", async () => {
    const all = Array.from({ length: 2300 }, (_, i) => i);
    const getPage = vi.fn(async (from: number, to: number) => ({ data: all.slice(from, to + 1), error: null }));
    expect((await fetchAllRows(getPage)).data).toEqual(all);
    expect(getPage).toHaveBeenCalledTimes(3);
  });

  it("não devolve total parcial quando uma página falha", async () => {
    const res = await fetchAllRows(async (from) =>
      from === 0 ? { data: Array(1000).fill(1), error: null } : { data: null, error: new Error("x") },
    );
    expect(res.data).toBeNull();
    expect(res.error).toBeTruthy();
  });
});

describe("distribuirPagamentos", () => {
  const h = (valor_delta: number, dia: string, acao = "registro") => ({ valor_delta, created_at: dia, acao });

  it("mantém cada pagamento na sua data e ignora acréscimos", () => {
    expect(distribuirPagamentos(150, [h(100, "2026-12-02"), h(20, "2026-12-03", "acrescimo"), h(30.5, "2026-11-30")])).toEqual({
      pagamentos: [{ valor: 30.5, created_at: "2026-11-30" }, { valor: 100, created_at: "2026-12-02" }],
      restante: 19.5,
    });
  });

  it("não soma mais que o valor pago após estorno", () => {
    const r = distribuirPagamentos(80, [h(100, "2026-12-01"), h(-20, "2026-12-02")]);
    expect(r).toEqual({ pagamentos: [{ valor: 80, created_at: "2026-12-01" }], restante: 0 });
  });
});

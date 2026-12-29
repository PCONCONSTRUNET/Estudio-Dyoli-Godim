import { describe, expect, it, vi } from "vitest";
import { fetchAllRows } from "./fetch-all";
import { distribuirPagamentos, isAtendimentoPagoPorLink, isHistoricoPagoPorLink, vendasPagasPorLink } from "./faturas";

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
  const h = (valor_delta: number, created_at: string, acao = "registro") => ({ valor_delta, created_at, acao });
  const ANTES1 = "2026-11-10T15:00:00+00:00";
  const ANTES2 = "2026-12-05T15:00:00+00:00";
  const DEPOIS1 = "2026-12-29T15:00:00+00:00";
  const DEPOIS2 = "2027-01-10T15:00:00+00:00";

  it("não mexe em pagamentos anteriores ao corte", () => {
    const r = distribuirPagamentos(150, [h(50, ANTES1), h(100, ANTES2)]);
    expect(r).toMatchObject({ pagamentos: [], anterior: 150, temNovos: false });
  });

  it("pagamento novo entra na sua data sem mover a parte antiga", () => {
    const r = distribuirPagamentos(180.5, [h(100, ANTES1), h(50, DEPOIS1), h(30.5, DEPOIS2), h(20, DEPOIS2, "acrescimo")]);
    expect(r).toEqual({
      anterior: 100,
      dataAnterior: ANTES1,
      temNovos: true,
      pagamentos: [{ valor: 50, created_at: DEPOIS1 }, { valor: 30.5, created_at: DEPOIS2 }],
    });
  });

  it("estorno novo não gera valor a mais", () => {
    const r = distribuirPagamentos(100, [h(100, ANTES1), h(50, DEPOIS1), h(-50, DEPOIS2)]);
    expect(r).toMatchObject({ anterior: 100, pagamentos: [] });
  });
});

describe("pago pelo link", () => {
  it("reconhece o link e não confunde com pagamento manual ou direto no app", () => {
    expect(isHistoricoPagoPorLink({ observacao: "Link MP #123 · Tatuagem" })).toBe(true);
    expect(isHistoricoPagoPorLink({ observacao: "pagou em dinheiro" })).toBe(false);
    expect(isAtendimentoPagoPorLink({ payment_id: "123:abc" })).toBe(true);
    expect(isAtendimentoPagoPorLink({ origem: "link_pagamento" })).toBe(true);
    expect(isAtendimentoPagoPorLink({ origem: "app", payment_id: "123" })).toBe(false);
  });

  it("lista só vendas de links realmente pagos", () => {
    const abatidas = [{ id: "v1", tipo: "venda" }, { id: "a1", tipo: "agendamento" }];
    expect([...vendasPagasPorLink([
      { status: "pago", faturas_abatidas: abatidas },
      { status: "pendente", faturas_abatidas: [{ id: "v2", tipo: "venda" }] },
      { status: "pago", faturas_abatidas: null },
    ])]).toEqual(["v1"]);
  });
});

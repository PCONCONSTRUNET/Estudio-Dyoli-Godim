import { describe, expect, it, vi } from "vitest";
import {
  buildPaymentConfirmedBotMessage,
  normalizeMpPaymentMethod,
  planPaymentLinkAmortization,
  roundCurrency2,
  type PendingInvoiceInput,
} from "../../supabase/functions/_shared/payment-link-plan.ts";
import { processApprovedPaymentLink } from "../../supabase/functions/_shared/process-payment-link.ts";

describe("normalizeMpPaymentMethod", () => {
  it("mapeia métodos retornados pelo Mercado Pago para os formatos do sistema", () => {
    expect(normalizeMpPaymentMethod("bank_transfer", "pix")).toBe("pix");
    expect(normalizeMpPaymentMethod("pix", "pix")).toBe("pix");
    expect(normalizeMpPaymentMethod("credit_card", "visa")).toBe("cartao");
    expect(normalizeMpPaymentMethod("debit_card", "elo")).toBe("cartao");
    expect(normalizeMpPaymentMethod("ticket", "bolbradesco")).toBe("boleto");
    expect(normalizeMpPaymentMethod("account_money", "account_money")).toBe("mercadopago");
  });
});

describe("planPaymentLinkAmortization", () => {
  it("abate da menor pendência para a maior deixando saldo restante em aberto (ex: R$ 500 devendo, link R$ 200)", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "ag-maior",
        tipo: "agendamento",
        servico: "Mechas",
        data: "2026-11-10",
        valorTotal: 360,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
      {
        id: "ag-menor",
        tipo: "agendamento",
        servico: "Hidratação",
        data: "2026-11-20",
        valorTotal: 140,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
    ];

    const plan = planPaymentLinkAmortization(200, pendentes);

    expect(plan.valorAbatido).toBe(200);
    expect(plan.saldoExcedente).toBe(0);
    expect(plan.allocations).toHaveLength(2);

    // 1a alocação: menor pendência (R$ 140) quitada integralmente
    expect(plan.allocations[0]).toMatchObject({
      id: "ag-menor",
      restanteAntes: 140,
      aPagar: 140,
      novoValorPagoDb: 140,
      quitada: true,
    });

    // 2a alocação: R$ 60 abatidos da de R$ 360 -> ficam R$ 300 pendentes
    expect(plan.allocations[1]).toMatchObject({
      id: "ag-maior",
      restanteAntes: 360,
      aPagar: 60,
      novoValorPagoDb: 60,
      quitada: false,
    });
  });

  it("considera pagamento prévio e desconto de crédito ao calcular o restante e joga sobra para saldoExcedente", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "ag-parcial",
        tipo: "agendamento",
        servico: "Escova",
        data: "2026-11-15",
        valorTotal: 250,
        valorPagoDb: 60,
        valorDescontoCredito: 40, // restante real = 150
      },
      {
        id: "ag-quitada",
        tipo: "agendamento",
        servico: "Sobrancelha",
        data: "2026-11-01",
        valorTotal: 50,
        valorPagoDb: 50,
        valorDescontoCredito: 0, // já quitada -> ignorada
      },
    ];

    const plan = planPaymentLinkAmortization(200, pendentes);

    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]).toMatchObject({
      id: "ag-parcial",
      restanteAntes: 150,
      aPagar: 150,
      novoValorPagoDb: 210, // 60 + 150 (+ 40 crédito = 250 total)
      quitada: true,
    });
    expect(plan.valorAbatido).toBe(150);
    expect(plan.saldoExcedente).toBe(50);
  });

  it("cliente sem pendências ou avulso envia 100% para saldoExcedente", () => {
    const plan = planPaymentLinkAmortization(189.9, []);
    expect(plan.allocations).toEqual([]);
    expect(plan.valorAbatido).toBe(0);
    expect(plan.saldoExcedente).toBe(189.9);
  });

  it("mantém precisão de 2 casas decimais e ordena empates por data e id", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "vd-2",
        tipo: "venda",
        servico: "Venda de Produtos",
        data: "2026-11-25",
        valorTotal: 33.33,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
      {
        id: "ag-1",
        tipo: "agendamento",
        servico: "Corte",
        data: "2026-11-20",
        valorTotal: 33.33,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
    ];

    const plan = planPaymentLinkAmortization(50, pendentes);
    expect(roundCurrency2(plan.valorAbatido + plan.saldoExcedente)).toBe(50);
    expect(plan.allocations[0].id).toBe("ag-1");
    expect(plan.allocations[0].aPagar).toBe(33.33);
    expect(plan.allocations[1].id).toBe("vd-2");
    expect(plan.allocations[1].aPagar).toBe(16.67);
    expect(plan.allocations[1].quitada).toBe(false);
  });

  it("prioriza a fatura de hoje com valor exato mesmo quando há dívida menor antiga (caso Claudiceia)", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "ag-antigo-17-11",
        tipo: "agendamento",
        servico: "Design de sobrancelhas",
        data: "2026-11-17",
        valorTotal: 35,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
      {
        id: "ag-hoje-08-12",
        tipo: "agendamento",
        servico: "Design de sobrancelhas + Depilação buço com cera",
        data: "2026-12-08",
        valorTotal: 45,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
    ];

    const plan = planPaymentLinkAmortization(45, pendentes);
    expect(plan.valorAbatido).toBe(45);
    expect(plan.saldoExcedente).toBe(0);
    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]).toMatchObject({
      id: "ag-hoje-08-12",
      aPagar: 45,
      quitada: true,
    });
  });

  it("prioriza o atendimento mais recente (hoje) quando há duas faturas de mesmo valor (caso Cris Melo)", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "ag-antigo-03-11",
        tipo: "agendamento",
        servico: "Excesso sobrancelha",
        data: "2026-11-03",
        valorTotal: 20,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
      {
        id: "ag-hoje-08-12",
        tipo: "agendamento",
        servico: "Excesso sobrancelha",
        data: "2026-12-08",
        valorTotal: 20,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
    ];

    const plan = planPaymentLinkAmortization(20, pendentes);
    expect(plan.valorAbatido).toBe(20);
    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]).toMatchObject({
      id: "ag-hoje-08-12",
      aPagar: 20,
      quitada: true,
    });
  });

  it("restringe estritamente às faturas selecionadas quando targetInvoiceIds é informado (Por Fatura)", () => {
    const pendentes: PendingInvoiceInput[] = [
      {
        id: "ag-antigo-17-11",
        tipo: "agendamento",
        servico: "Buço",
        data: "2026-11-17",
        valorTotal: 35,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
      {
        id: "ag-hoje-08-12",
        tipo: "agendamento",
        servico: "Design de sobrancelhas",
        data: "2026-12-08",
        valorTotal: 45,
        valorPagoDb: 0,
        valorDescontoCredito: 0,
      },
    ];

    const planParcial = planPaymentLinkAmortization(20, pendentes, {
      targetInvoiceIds: ["ag-hoje-08-12"],
    });
    expect(planParcial.valorAbatido).toBe(20);
    expect(planParcial.saldoExcedente).toBe(0);
    expect(planParcial.allocations).toHaveLength(1);
    expect(planParcial.allocations[0]).toMatchObject({
      id: "ag-hoje-08-12",
      aPagar: 20,
      quitada: false,
      novoValorPagoDb: 20,
    });

    const planExcedente = planPaymentLinkAmortization(60, pendentes, {
      targetInvoiceIds: ["ag-hoje-08-12"],
    });
    expect(planExcedente.valorAbatido).toBe(45);
    expect(planExcedente.saldoExcedente).toBe(15);
    expect(planExcedente.allocations).toHaveLength(1);
    expect(planExcedente.allocations[0]).toMatchObject({
      id: "ag-hoje-08-12",
      aPagar: 45,
      quitada: true,
    });
  });
});

describe("processApprovedPaymentLink (idempotência e filtro)", () => {
  it("ignora pagamentos cuja external_reference não começa com LINK_", async () => {
    const mockSupabase = { from: vi.fn() };
    const res = await processApprovedPaymentLink(mockSupabase, {
      id: 123,
      external_reference: "ag-uuid-comum",
    });
    expect(res).toEqual({ handled: false });
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("retorna alreadyProcessed=true quando o link já foi pago em webhook anterior", async () => {
    const existingLink = { id: "link-1", status: "pago", valor: 200 };
    const claimBuilder = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const fetchBuilder = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: existingLink, error: null }),
    };

    const from = vi
      .fn()
      .mockReturnValueOnce(claimBuilder)
      .mockReturnValueOnce(fetchBuilder);

    const res = await processApprovedPaymentLink(
      { from },
      { id: 999, external_reference: "LINK_link-1" },
    );

    expect(res).toEqual({
      handled: true,
      alreadyProcessed: true,
      link: existingLink,
    });
  });
});

describe("buildPaymentConfirmedBotMessage", () => {
  it("monta mensagem curta padrão confirmando pagamento com descrição e forma", () => {
    const msg = buildPaymentConfirmedBotMessage({
      clienteNome: "Maria Silva",
      paidAmount: 200,
      descricao: "Hidratação",
      metodoReal: "pix",
    });

    expect(msg).toContain("Olá, Maria!");
    expect(msg).toContain("200,00");
    expect(msg).toContain("PIX");
    expect(msg).toContain("Hidratação");
    expect(msg).toContain("confirmado");
  });

  it("marca explicitamente quando o pagamento for um Sinal", () => {
    const msg = buildPaymentConfirmedBotMessage({
      clienteNome: "Ana Paula",
      paidAmount: 100,
      descricao: "Sinal — Microblading",
      metodoReal: "cartao",
    });

    expect(msg).toContain("Sinal confirmado");
    expect(msg).toContain("Cartão");
    expect(msg).toContain("100,00");
  });

  it("marca quando o pagamento abateu saldo pendente e aceita template customizado", () => {
    const defaultMsg = buildPaymentConfirmedBotMessage({
      clienteNome: "Juliana Lima",
      paidAmount: 200,
      descricao: "Pagamento parcial",
      metodoReal: "pix",
      valorAbatido: 200,
      saldoExcedente: 0,
    });
    expect(defaultMsg).toContain("Abatido do seu saldo pendente");

    const customMsg = buildPaymentConfirmedBotMessage({
      clienteNome: "Carla Souza",
      paidAmount: 150,
      descricao: "Sinal Mechas",
      metodoReal: "pix",
      template: "Oi {nome}, {tipo} de {valor} em {forma} ({descricao}) confirmado!",
    });
    expect(customMsg).toBe("Oi Carla, Sinal de R$\u00a0150,00 em PIX (Sinal Mechas) confirmado!");
  });

  it("processApprovedPaymentLink com is_sinal=true deposita na carteira (credito_saldo) e registra Adição de Crédito", async () => {
    const claimedSinal = {
      id: "link-sinal-1",
      user_id: "cli-sinal",
      cliente_nome: "Maria Silva",
      whatsapp: "48999991234",
      descricao: "Sinal — Microblading",
      valor: 100,
      status: "pendente",
      is_sinal: true,
      preference_id: "transparent:pix,cartao|sinal",
    };

    const agInserts: any[] = [];
    const linkUpdates: any[] = [];
    const rpcMock = vi.fn().mockResolvedValue({ error: null });
    const invokeMock = vi.fn().mockResolvedValue({ error: null });

    const from = vi.fn((table: string) => {
      if (table === "payment_links") {
        const chain: any = {
          update: vi.fn((payload: any) => {
            linkUpdates.push(payload);
            return chain;
          }),
          eq: vi.fn(() => chain),
          select: vi.fn(() => chain),
          maybeSingle: vi.fn().mockResolvedValue({ data: claimedSinal, error: null }),
          single: vi.fn().mockResolvedValue({
            data: { ...claimedSinal, status: "pago", valor_abatido: 0, valor_excedente: 100 },
            error: null,
          }),
        };
        return chain;
      }
      if (table === "profiles") {
        const chain: any = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          maybeSingle: vi.fn().mockResolvedValue({
            data: { credito_saldo: 50, whatsapp: "48999991234" },
            error: null,
          }),
        };
        return chain;
      }
      if (table === "agendamentos") {
        return {
          insert: vi.fn((payload: any) => {
            agInserts.push(payload);
            return {
              select: () => ({
                single: vi.fn().mockResolvedValue({ data: { id: "ag-sinal-1" }, error: null }),
              }),
            };
          }),
        };
      }
      if (table === "pagamento_historico") {
        return { insert: vi.fn().mockResolvedValue({ error: null }) };
      }
      if (table === "configuracoes_lembretes") {
        const chain: any = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          // Desativado no teste para evitar chamadas de rede externas
          maybeSingle: vi.fn().mockResolvedValue({
            data: { ativo: false, mensagem: "" },
            error: null,
          }),
        };
        return chain;
      }
      return {};
    });

    const res = await processApprovedPaymentLink(
      { from, rpc: rpcMock, functions: { invoke: invokeMock } },
      {
        id: "mp-pay-77",
        external_reference: "LINK_link-sinal-1",
        transaction_amount: 100,
        payment_type_id: "pix",
        payment_method_id: "pix",
        date_approved: "2026-12-07T15:00:00Z",
      },
    );

    expect(res.handled).toBe(true);
    // 50 existente + 100 pago = 150 na carteira
    expect(rpcMock).toHaveBeenCalledWith("admin_set_credito_saldo", {
      p_user_id: "cli-sinal",
      p_novo_saldo: 150,
    });
    expect(agInserts).toHaveLength(1);
    expect(agInserts[0]).toMatchObject({
      user_id: "cli-sinal",
      servico: "Adição de Crédito",
      valor: 100,
      valor_pago: 100,
      valor_credito: 100,
      origem: "link_pagamento",
    });
    // Finaliza link sem abater dívidas antigas
    expect(linkUpdates[1]).toMatchObject({
      status: "pago",
      valor_abatido: 0,
      valor_excedente: 100,
    });
    expect(invokeMock).toHaveBeenCalledWith("send-push", {
      body: expect.objectContaining({
        role: "admin",
        title: "Link pago Maria Silva",
        url: "/admin",
      }),
    });
  });
});

import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PagamentosTab from "./PagamentosTab";

const { sendWhatsAppViaApiMock, agUpdateMock, histInsertMock, fromMock } = vi.hoisted(() => ({
  sendWhatsAppViaApiMock: vi.fn(),
  agUpdateMock: vi.fn(),
  histInsertMock: vi.fn(),
  fromMock: vi.fn(),
}));

vi.mock("@/lib/notify-webhook", () => ({
  sendWhatsAppViaApi: sendWhatsAppViaApiMock,
}));

vi.mock("@/contexts/ConfirmContext", () => ({
  useConfirm: () => ({ confirm: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: "admin-1", user_metadata: { nome: "Admin" } } } }),
    },
    from: fromMock,
  },
}));

const makeSelectChain = (result: any) => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    or: () => chain,
    order: () => chain,
    limit: vi.fn().mockResolvedValue(result),
  };
  return chain;
};

describe("PagamentosTab - sync após baixa e cobrança via WhatsApp", () => {
  beforeEach(() => {
    sendWhatsAppViaApiMock.mockReset().mockResolvedValue({ ok: true });
    agUpdateMock.mockReset().mockResolvedValue({ error: null });
    histInsertMock.mockReset().mockResolvedValue({
      data: {
        id: "hist-new",
        agendamento_id: "ag-joia",
        valor_delta: 130,
        acao: "registro",
        observacao: "",
        created_at: "2026-11-30T20:13:30.000Z",
      },
      error: null,
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "despesas" || table === "vendas") {
        return makeSelectChain({ data: [], error: null });
      }
      if (table === "pagamento_historico") {
        return {
          ...makeSelectChain({ data: [], error: null }),
          insert: (payload: any) => ({
            select: () => ({
              single: () => histInsertMock(payload),
            }),
          }),
        };
      }
      if (table === "agendamentos") {
        return {
          ...makeSelectChain({ data: [], error: null }),
          update: (payload: any) => ({
            eq: (col: string, id: string) => agUpdateMock(payload, id),
          }),
        };
      }
      return makeSelectChain({ data: [], error: null });
    });
  });

  it("mantém o saldo atualizado e envia a cobrança com o valor correto mesmo com onUpdate pendente", async () => {
    const agendamentos = [
      {
        id: "ag-aval",
        servico: "AVALIAÇÃO",
        variacao: null,
        data_agendamento: "2026-10-27",
        horario: "17:30",
        valor: 380,
        valor_pago: 370,
        status: "concluido",
        forma_pagamento: "pix",
        user_id: "u-jessica",
        cliente_nome: "Jessica Alves",
        created_at: "2026-10-19T21:52:07.000Z",
        paid_at: "2026-11-28T23:33:40.000Z",
      },
      {
        id: "ag-joia",
        servico: "Venda de joia",
        variacao: null,
        data_agendamento: "2026-06-08",
        horario: "17:30",
        valor: 3123,
        valor_pago: 739,
        status: "concluido",
        forma_pagamento: "pix",
        user_id: "u-jessica",
        cliente_nome: "Jessica Alves",
        created_at: "2026-06-09T00:20:59.000Z",
        paid_at: "2026-10-26T12:13:22.000Z",
      },
    ];

    render(
      <PagamentosTab
        agendamentos={agendamentos}
        getClientName={(_, nome) => nome || "Cliente"}
        onUpdate={vi.fn()}
        clientes={[{ id: "u-jessica", nome: "Jessica Alves", whatsapp: "48999783239" }]}
      />
    );

    // Seleciona o filtro "Pendente" (sem busca por texto — cenário da race condition)
    fireEvent.click(screen.getByRole("button", { name: /^Pendente/i }));

    // Aguarda exibir R$ 2.394,00 pendente
    await waitFor(() => {
      expect(screen.getByTitle("Registrar pagamento")).toBeInTheDocument();
    });

    // Abre modal de pagamento e dá baixa de R$ 130,00 no modo Por Fatura na Venda de joia
    fireEvent.click(screen.getByTitle("Registrar pagamento"));
    fireEvent.click(screen.getByRole("button", { name: /Por Fatura/i }));
    const joiaButtons = screen.getAllByRole("button", { name: /Venda de joia/i });
    fireEvent.click(joiaButtons[joiaButtons.length - 1]);

    const valorInput = screen.getByPlaceholderText("0,00");
    fireEvent.change(valorInput, { target: { value: "130" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/i }));

    await waitFor(() => {
      expect(agUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ valor_pago: 869 }),
        "ag-joia"
      );
    });

    // Mesmo após refetchKey disparar fetchHistoricoEDespesas com prop `agendamentos` ainda antiga,
    // o saldo exibido e o botão Cobrar devem refletir R$ 2.264,00 (e nunca voltar para R$ 2.394,00).
    await waitFor(() => {
      expect(screen.getByText(/R\$\s*2\.264,00/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle("Enviar cobrança via WhatsApp"));
    await waitFor(() => {
      expect(sendWhatsAppViaApiMock).toHaveBeenCalledTimes(1);
    });
    const sentMsg = sendWhatsAppViaApiMock.mock.calls[0][1] as string;
    expect(sentMsg).toContain("Saldo pendente:* R$\u00a02.264,00");
    expect(sentMsg).toContain("Valor já pago:* R$\u00a01.239,00");
    expect(sentMsg).toContain("Venda de joia — R$\u00a02.254,00");
  });

  it("não soma valor_desconto_credito dentro de agendamentos.valor_pago ao quitar restante", async () => {
    const agendamentos = [
      {
        id: "ag-cred",
        servico: "TATUAGEM",
        variacao: null,
        data_agendamento: "2026-07-21",
        horario: "13:00",
        valor: 500,
        valor_pago: 401,
        valor_desconto_credito: 51,
        status: "concluido",
        forma_pagamento: "pix",
        user_id: "u-mayara",
        cliente_nome: "Mayara Cristina",
        created_at: "2026-07-07T18:30:56.000Z",
      },
    ];

    render(
      <PagamentosTab
        agendamentos={agendamentos}
        getClientName={(_, nome) => nome || "Cliente"}
        onUpdate={vi.fn()}
        clientes={[{ id: "u-mayara", nome: "Mayara Cristina", whatsapp: "48999982337" }]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^Pendente/i }));
    await waitFor(() => {
      expect(screen.getByTitle("Registrar pagamento")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle("Registrar pagamento"));
    const valorInput = screen.getByPlaceholderText("0,00");
    fireEvent.change(valorInput, { target: { value: "48" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/i }));

    await waitFor(() => {
      expect(agUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ valor_pago: 449, status: "concluido" }),
        "ag-cred"
      );
    });
  });

  it("mostra 30 clientes, carrega mais 50 e mantém o total completo", async () => {
    const agendamentos = Array.from({ length: 200 }, (_, i) => ({
      id: `ag-${i}`, servico: "Lash", variacao: null, data_agendamento: "2026-12-01", horario: "10:00",
      valor: 10, valor_pago: 0, status: "confirmado", user_id: `u-${i}`, cliente_nome: `Cliente ${i}`,
      created_at: "2026-12-01T10:00:00Z",
    }));
    render(<PagamentosTab agendamentos={agendamentos} getClientName={(_, nome) => nome || ""} />);
    fireEvent.click(screen.getByRole("button", { name: /^Pendente/i }));
    const limpar = screen.queryByTitle("Limpar data");
    if (limpar) fireEvent.click(limpar);

    await waitFor(() => expect(screen.getAllByTitle("Registrar pagamento")).toHaveLength(30));
    expect(screen.getByText(/R\$\s*2\.000,00/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Carregar mais 50"));
    expect(screen.getAllByTitle("Registrar pagamento")).toHaveLength(80);
    expect(screen.getByText("Carregar mais 100")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Ver tudo"));
    expect(screen.getAllByTitle("Registrar pagamento")).toHaveLength(200);
  });
});

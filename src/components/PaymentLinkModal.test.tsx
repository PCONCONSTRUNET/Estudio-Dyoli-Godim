import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PaymentLinkModal, {
  buildPaymentLinkWhatsappMessage,
  formatWhatsappDisplay,
} from "./PaymentLinkModal";

const { invokeMock, sendWhatsAppViaApiMock, fromMock, toastSuccessMock, toastErrorMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  sendWhatsAppViaApiMock: vi.fn(),
  fromMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@/lib/notify-webhook", () => ({
  sendWhatsAppViaApi: sendWhatsAppViaApiMock,
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    info: vi.fn(),
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: {
      invoke: invokeMock,
    },
    from: fromMock,
  },
}));

describe("PaymentLinkModal helpers", () => {
  it("formata WhatsApp com ou sem DDI 55 para exibição limpa", () => {
    expect(formatWhatsappDisplay("5548999991234")).toBe("(48) 99999-1234");
    expect(formatWhatsappDisplay("48999991234")).toBe("(48) 99999-1234");
    expect(formatWhatsappDisplay("4832221111")).toBe("(48) 3222-1111");
  });

  it("monta mensagem clara com link de pagamento, valor e serviço", () => {
    const msg = buildPaymentLinkWhatsappMessage({
      clienteNome: "Maria Silva",
      valor: 200,
      descricao: "Mechas + Hidratação",
      initPoint: "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=abc",
    });

    expect(msg).toContain("Maria");
    expect(msg).toContain("link de pagamento");
    expect(msg).toContain("Mechas + Hidratação");
    expect(msg).toContain("200,00");
    expect(msg).toContain("https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=abc");
  });
});

describe("PaymentLinkModal fluxo de seleção de cliente e envio WhatsApp via API", () => {
  const clientes = [
    { id: "cli-1", nome: "Maria Silva", whatsapp: "5548999991234" },
    { id: "cli-2", nome: "Ana Costa", whatsapp: "" },
  ];

  beforeEach(() => {
    invokeMock.mockReset();
    sendWhatsAppViaApiMock.mockReset().mockResolvedValue({ ok: true });
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();

    const makeChain = (rows: any[]) => {
      const chain: any = {
        select: () => chain,
        neq: () => chain,
        eq: () => chain,
        ilike: () => chain,
        or: () => chain,
        order: () => chain,
        limit: vi.fn().mockResolvedValue({ data: rows, error: null }),
        update: () => ({
          eq: vi.fn().mockResolvedValue({ error: null }),
        }),
      };
      return chain;
    };

    fromMock.mockImplementation(() => makeChain([]));
  });

  it("preenche o WhatsApp automaticamente ao selecionar cliente e envia o mesmo link gerado via API", async () => {
    const generatedUrl = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=link-123";
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-1",
          user_id: "cli-1",
          cliente_nome: "Maria Silva",
          whatsapp: "48999991234",
          descricao: "Progressiva",
          valor: 200,
          status: "pendente",
          init_point: generatedUrl,
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-02T20:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={clientes}
        pendingByUserId={{ "cli-1": 500 }}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.focus(nomeInput);

    const mariaOpt = await screen.findByText("Maria Silva");
    fireEvent.click(mariaOpt);

    const wppInput = screen.getByPlaceholderText("(48) 99999-9999") as HTMLInputElement;
    expect(wppInput.value).toBe("(48) 99999-1234");
    expect(screen.getByText("✓ do cadastro")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Ex: 200,00"), {
      target: { value: "200,00" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("Ex: Micropigmentação, Sinal, Pagamento parcial..."),
      { target: { value: "Progressiva" } },
    );

    // 1. Clica em "Gerar Link"
    fireEvent.click(screen.getByRole("button", { name: /Gerar Link/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(generatedUrl)).toBeInTheDocument();

    // 2. Agora clica no botão principal de envio ("Enviar Link no WhatsApp") — NÃO deve gerar outro link
    fireEvent.click(screen.getByRole("button", { name: /Enviar Link no WhatsApp/i }));

    await waitFor(() => {
      expect(sendWhatsAppViaApiMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeMock).toHaveBeenCalledTimes(1);

    const [sentNumber, sentMessage] = sendWhatsAppViaApiMock.mock.calls[0];
    expect(sentNumber).toBe("48999991234");
    expect(sentMessage).toContain(generatedUrl);
    expect(sentMessage).toContain("Progressiva");
    expect(sentMessage).toContain("200,00");
  });

  it("gera o link e já envia automaticamente pela API ao clicar em 'Gerar e Enviar WhatsApp'", async () => {
    const generatedUrl = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=direto-456";
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-2",
          user_id: "cli-1",
          cliente_nome: "Maria Silva",
          whatsapp: "48999991234",
          descricao: "Escova Modelada",
          valor: 120,
          status: "pendente",
          init_point: generatedUrl,
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-02T20:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={clientes}
        pendingByUserId={{}}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.focus(nomeInput);
    fireEvent.click(await screen.findByText("Maria Silva"));

    fireEvent.change(screen.getByPlaceholderText("Ex: 200,00"), {
      target: { value: "120" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("Ex: Micropigmentação, Sinal, Pagamento parcial..."),
      { target: { value: "Escova Modelada" } },
    );

    fireEvent.click(screen.getByRole("button", { name: /Gerar e Enviar WhatsApp/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
      expect(sendWhatsAppViaApiMock).toHaveBeenCalledTimes(1);
    });

    const [sentNumber, sentMessage] = sendWhatsAppViaApiMock.mock.calls[0];
    expect(sentNumber).toBe("48999991234");
    expect(sentMessage).toContain(generatedUrl);
    expect(sentMessage).toContain("Escova Modelada");
    expect(sentMessage).toContain("120,00");
  });

  it("encontra cliente presente apenas em agendamentos.cliente_nome, preenche WhatsApp vinculado e mantém user_id nulo", async () => {
    const makeChain = (rows: any[]) => {
      const chain: any = {
        select: () => chain,
        neq: () => chain,
        eq: () => chain,
        ilike: () => chain,
        or: () => chain,
        order: () => chain,
        limit: vi.fn().mockResolvedValue({ data: rows, error: null }),
        update: () => ({
          eq: vi.fn().mockResolvedValue({ error: null }),
        }),
      };
      return chain;
    };

    fromMock.mockImplementation((table: string) => {
      if (table === "agendamentos") {
        return makeChain([
          { user_id: "catia-id", cliente_nome: "Edith Theresinha Linck" },
        ]);
      }
      return makeChain([]);
    });

    const generatedUrl = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=edith-789";
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-edith",
          user_id: null,
          cliente_nome: "Edith Theresinha Linck",
          whatsapp: "48991684714",
          descricao: "Retoque",
          valor: 150,
          status: "pendente",
          init_point: generatedUrl,
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-03T18:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={[{ id: "catia-id", nome: "Catia Linck", whatsapp: "48991684714" }]}
        pendingByUserId={{}}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.focus(nomeInput);
    fireEvent.change(nomeInput, { target: { value: "edith" } });

    const edithOpt = await screen.findByText("Edith Theresinha Linck");
    fireEvent.click(edithOpt);

    const wppInput = screen.getByPlaceholderText("(48) 99999-9999") as HTMLInputElement;
    expect(wppInput.value).toBe("(48) 99168-4714");

    fireEvent.change(screen.getByPlaceholderText("Ex: 200,00"), {
      target: { value: "150" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Gerar Link/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeMock.mock.calls[0][1].body).toMatchObject({
      mode: "payment_link",
      user_id: null,
      cliente_nome: "Edith Theresinha Linck",
      whatsapp: "48991684714",
      amount: 150,
    });
  });

  it("permite marcar link como Sinal (entra na carteira) e envia is_sinal=true", async () => {
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-sinal",
          user_id: "cli-1",
          cliente_nome: "Maria Silva",
          whatsapp: "48999991234",
          descricao: "Sinal — Atendimento",
          valor: 100,
          status: "pendente",
          is_sinal: true,
          init_point: "https://www.estudiodyoligodim.com.br/pagar/pl-sinal",
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-07T12:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={clientes}
        pendingByUserId={{ "cli-1": 300 }}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.focus(nomeInput);
    fireEvent.click(await screen.findByText("Maria Silva"));

    // Liga a opção "É um Sinal?"
    const sinalSwitch = screen.getByRole("switch", { name: /Marcar como Sinal/i });
    fireEvent.click(sinalSwitch);

    expect(
      screen.getByText(/entra no saldo da cliente e desconta automático no próximo serviço manual/i),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Ex: 200,00"), {
      target: { value: "100" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Gerar Link/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeMock.mock.calls[0][1].body).toMatchObject({
      mode: "payment_link",
      user_id: "cli-1",
      amount: 100,
      is_sinal: true,
      description: "Sinal — Atendimento",
    });
  });

  it("permite alternar para Por Fatura, selecionar uma fatura específica e enviar target_invoice_ids", async () => {
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-fatura-1",
          user_id: "cli-1",
          cliente_nome: "Maria Silva",
          whatsapp: "48999991234",
          descricao: "Design de sobrancelhas",
          valor: 45,
          status: "pendente",
          is_sinal: false,
          target_invoice_ids: ["ag-hoje"],
          init_point: "https://www.estudiodyoligodim.com.br/pagar/pl-fatura-1",
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-08T14:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={clientes}
        pendingByUserId={{ "cli-1": 80 }}
        pendingFaturasByUserId={{
          "cli-1": [
            {
              id: "ag-hoje",
              servico: "Design de sobrancelhas",
              data: "2026-12-08",
              restante: 45,
              valorTotal: 45,
              valorPago: 0,
            },
            {
              id: "ag-antigo",
              servico: "Depilação buço",
              data: "2026-11-17",
              restante: 35,
              valorTotal: 35,
              valorPago: 0,
            },
          ],
        }}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.focus(nomeInput);
    fireEvent.click(await screen.findByText("Maria Silva"));

    expect(screen.getByText(/Geral \(Todas\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Por Fatura/i }));

    // Ao entrar em Por Fatura, já pré-seleciona a fatura mais recente (08/12)
    expect(await screen.findByText("Design de sobrancelhas")).toBeInTheDocument();
    expect(screen.getByText("Depilação buço")).toBeInTheDocument();

    const valorInput = screen.getByPlaceholderText("Ex: 200,00") as HTMLInputElement;
    expect(valorInput.value).toBe("45,00");

    // Adiciona a fatura antiga e depois desmarca, garantindo recálculo dinâmico
    fireEvent.click(screen.getByText("Depilação buço"));
    expect(valorInput.value).toBe("80,00");
    fireEvent.click(screen.getByText("Depilação buço"));
    expect(valorInput.value).toBe("45,00");

    fireEvent.click(screen.getByRole("button", { name: /Gerar Link/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeMock.mock.calls[0][1].body).toMatchObject({
      mode: "payment_link",
      user_id: "cli-1",
      amount: 45,
      target_invoice_ids: ["ag-hoje"],
      description: "Design de sobrancelhas",
    });
  });

  it("aceita número internacional (+45 176 23141791) sem truncar e envia com +DDI intacto", async () => {
    const generatedUrl = "https://www.estudiodyoligodim.com.br/pagar/pl-intl";
    invokeMock.mockResolvedValue({
      data: {
        ok: true,
        link: {
          id: "pl-intl",
          user_id: null,
          cliente_nome: "Freja Jensen",
          whatsapp: "+4517623141791",
          descricao: "Design de sobrancelhas",
          valor: 100,
          status: "pendente",
          init_point: generatedUrl,
          forma_pagamento: null,
          valor_abatido: 0,
          valor_excedente: 0,
          paid_at: null,
          created_at: "2026-12-14T23:00:00Z",
        },
      },
      error: null,
    });

    render(
      <PaymentLinkModal
        open={true}
        onClose={vi.fn()}
        clientes={clientes}
        pendingByUserId={{}}
      />,
    );

    const nomeInput = screen.getByPlaceholderText("Digite o nome ou selecione...");
    fireEvent.change(nomeInput, { target: { value: "Freja Jensen" } });

    const wppInput = screen.getByPlaceholderText("(48) 99999-9999") as HTMLInputElement;
    fireEvent.change(wppInput, { target: { value: "+45 176 23141791" } });
    expect(wppInput.value).toBe("+45 176 23141791");

    fireEvent.change(screen.getByPlaceholderText("Ex: 200,00"), {
      target: { value: "100" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Gerar e Enviar WhatsApp/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
      expect(sendWhatsAppViaApiMock).toHaveBeenCalledTimes(1);
    });

    expect(invokeMock.mock.calls[0][1].body).toMatchObject({
      mode: "payment_link",
      cliente_nome: "Freja Jensen",
      whatsapp: "+4517623141791",
    });
    expect(sendWhatsAppViaApiMock.mock.calls[0][0]).toBe("+4517623141791");
  });
});

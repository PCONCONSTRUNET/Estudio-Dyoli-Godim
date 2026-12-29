import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BookingFlow from "./BookingFlow";

const {
  getUserMock,
  invokeMock,
  fromMock,
  sendPushMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  invokeMock: vi.fn(),
  fromMock: vi.fn(),
  sendPushMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
    success: vi.fn(),
  },
}));

vi.mock("@/lib/notify-webhook", () => ({
  notifyAgendamentoConfirmado: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/push-notify", () => ({
  sendPush: sendPushMock,
  showLocalNotification: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: getUserMock },
    functions: { invoke: invokeMock },
    from: fromMock,
  },
}));

function buildDefaultFromMock(opts?: {
  gatewayEnabled?: boolean;
  insertResult?: { data: any; error: any };
  preco?: number;
}) {
  const updateEqMock = vi.fn().mockResolvedValue({ error: null });
  const updateMock = vi.fn(() => ({ eq: updateEqMock }));

  fromMock.mockImplementation((table: string) => {
    if (table === "horarios_funcionamento") {
      return {
        select: vi.fn().mockResolvedValue({
          data: [0, 1, 2, 3, 4, 5, 6].map((d) => ({
            dia_semana: d,
            aberto: true,
            hora_inicio: "09:00",
            hora_fim: "18:00",
          })),
          error: null,
        }),
      };
    }
    if (table === "servicos_app") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data: { duracao_minutos: 60, nome: "Design", preco: opts?.preco ?? 170, descricao: "", categoria: "Sobrancelhas" },
              error: null,
            }),
          }),
        }),
      };
    }
    if (table === "gateway_configs") {
      return {
        select: () => ({
          eq: vi.fn().mockResolvedValue({
            data: opts?.gatewayEnabled
              ? [{ gateway: "mercadopago", pix_enabled: true, cartao_enabled: false, boleto_enabled: false }]
              : [],
            error: null,
          }),
        }),
      };
    }
    if (table === "horarios_bloqueados") {
      return {
        select: () => ({
          gte: () => ({
            lte: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        }),
      };
    }
    if (table === "profiles") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: { nome: "Maria", whatsapp: "48999999999" }, error: null }),
          }),
        }),
      };
    }
    if (table === "agendamentos") {
      return {
        select: () => ({
          gte: () => ({
            lte: () => ({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          }),
        }),
        insert: () => ({
          select: () => ({
            single: vi.fn().mockResolvedValue(
              opts?.insertResult ?? { data: { id: "ag-123" }, error: null }
            ),
          }),
        }),
        update: updateMock,
      };
    }
    return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
  });

  return { updateMock, updateEqMock };
}

async function advanceToConfirmScreen(paymentMethod?: "recepcao" | "pix") {
  await waitFor(() => expect(screen.queryByText(/Carregando datas disponíveis/i)).not.toBeInTheDocument());
  const dateBtn = await screen.findByText(/Selecione o dia/i);
  expect(dateBtn).toBeInTheDocument();

  const dayButtons = document.querySelectorAll("button");
  const firstDay = Array.from(dayButtons).find((b) => /^(Dom|Seg|Ter|Qua|Qui|Sex|Sáb)/.test((b.textContent || "").trim()));
  expect(firstDay).toBeTruthy();
  fireEvent.click(firstDay!);

  const firstTime = await screen.findByRole("button", { name: "09:00" });
  fireEvent.click(firstTime);

  const continuarBtn = await screen.findByRole("button", { name: /Continuar/i });
  fireEvent.click(continuarBtn);

  if (paymentMethod === "recepcao") {
    const recepBtn = await screen.findByRole("button", { name: /Pagar na recepção/i });
    fireEvent.click(recepBtn);
  } else if (paymentMethod === "pix") {
    const pixBtn = await screen.findByRole("button", { name: /Pagar agora por PIX/i });
    fireEvent.click(pixBtn);
  }
}

describe("BookingFlow - resiliência contra travamento de carregamento", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("desbloqueia o botão e exibe erro se supabase.auth.getUser lançar exceção", async () => {
    buildDefaultFromMock();
    getUserMock.mockRejectedValue(new Error("Lock timeout"));

    render(<BookingFlow service="Design" onBack={vi.fn()} onConfirm={vi.fn()} />);
    await advanceToConfirmScreen("recepcao");

    const confirmBtn = await screen.findByRole("button", { name: /Confirmar Agendamento/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Confirmar Agendamento/i })).not.toBeDisabled();
    });
  });

  it("trata res.error de create-payment (ex: CORS/rede), cancela agendamento pendente e libera o botão", async () => {
    const { updateMock, updateEqMock } = buildDefaultFromMock({ gatewayEnabled: true });
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", email: "c@test.com", user_metadata: { nome: "Maria" } } },
      error: null,
    });
    invokeMock.mockResolvedValue({
      data: null,
      error: new Error("Failed to send a request to the Edge Function"),
    });

    render(<BookingFlow service="Design" onBack={vi.fn()} onConfirm={vi.fn()} />);
    await advanceToConfirmScreen("pix");

    const pixBtn = await screen.findByRole("button", { name: /Gerar PIX/i });
    fireEvent.click(pixBtn);

    await waitFor(() => {
      expect(updateMock).toHaveBeenCalledWith({ status: "cancelado" });
      expect(updateEqMock).toHaveBeenCalledWith("id", "ag-123");
      expect(toastErrorMock).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Gerar PIX/i })).not.toBeDisabled();
    });
  });

  it("confirma agendamento na recepção imediatamente mesmo se sendPush ficar pendente ou falhar", async () => {
    buildDefaultFromMock();
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", email: "c@test.com", user_metadata: { nome: "Maria" } } },
      error: null,
    });
    sendPushMock.mockImplementation(() => new Promise(() => {}));
    const onConfirmMock = vi.fn();

    render(<BookingFlow service="Design" onBack={vi.fn()} onConfirm={onConfirmMock} />);
    await advanceToConfirmScreen("recepcao");

    const confirmBtn = await screen.findByRole("button", { name: /Confirmar Agendamento/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(onConfirmMock).toHaveBeenCalledTimes(1);
    });
  });

  it("cobra o valor exato de serviços com centavos (49,90 não vira 499)", async () => {
    buildDefaultFromMock({ gatewayEnabled: true, preco: 49.9 });
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", email: "c@test.com", user_metadata: { nome: "Maria" } } },
      error: null,
    });
    invokeMock.mockResolvedValue({ data: null, error: new Error("offline") });

    render(<BookingFlow service="Design" onBack={vi.fn()} onConfirm={vi.fn()} />);
    await advanceToConfirmScreen("pix");
    fireEvent.click(await screen.findByRole("button", { name: /Gerar PIX — R\$ 49,90/i }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "create-payment",
        expect.objectContaining({ body: expect.objectContaining({ amount: 49.9 }) }),
      );
    });
  });

  it("volta para a escolha de horário quando outra cliente reservou antes", async () => {
    buildDefaultFromMock({
      insertResult: { data: null, error: { code: "23P01", message: "Horário não está mais disponível" } },
    });
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });
    const onConfirm = vi.fn();

    render(<BookingFlow service="Design" onBack={vi.fn()} onConfirm={onConfirm} />);
    await advanceToConfirmScreen("recepcao");
    fireEvent.click(await screen.findByRole("button", { name: /Confirmar Agendamento/i }));

    expect(await screen.findByText(/Selecione o dia/i)).toBeInTheDocument();
    expect(toastErrorMock).toHaveBeenCalledWith(expect.stringMatching(/acabou de ser reservado/i));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

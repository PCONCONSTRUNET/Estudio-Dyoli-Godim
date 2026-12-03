import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PagarLink from "./PagarLink";

const { invokeMock, toastSuccessMock, toastErrorMock, toastInfoMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastInfoMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    info: toastInfoMock,
  },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: {
      invoke: invokeMock,
    },
  },
}));

const renderPagarRoute = (path = "/pagar/link-123") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pagar/:id" element={<PagarLink />} />
        <Route path="/" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>,
  );

describe("PagarLink — Checkout Transparente personalizado", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    toastInfoMock.mockReset();
  });

  it("carrega o link personalizado, gera QR Code PIX transparente e atualiza para confirmado ao verificar", async () => {
    const linkPendente = {
      id: "link-123",
      cliente_nome: "Maria Silva",
      descricao: "Hidratação + Escova",
      valor: 200,
      status: "pendente",
      forma_pagamento: null,
      paid_at: null,
      created_at: "2026-12-03T19:00:00Z",
      allowed_methods: { pix: true, cartao: true, boleto: false },
    };

    const pixCode = "00020126580014BR.GOV.BCB.PIX0136teste-chave-pix5204000053039865802BR";

    invokeMock.mockImplementation(async (fnName: string, opts: any) => {
      if (fnName === "create-payment" && opts?.body?.mode === "get_payment_link") {
        return {
          data: {
            ok: true,
            link: linkPendente,
            public_key: "APP_USR-test-public-key",
            gateway_methods: { pix: true, cartao: true, boleto: false },
          },
          error: null,
        };
      }
      if (fnName === "create-payment" && opts?.body?.mode === "pay_payment_link") {
        return {
          data: {
            ok: true,
            method: "pix",
            payment_id: "998877",
            status: "pending",
            qr_code: pixCode,
            qr_code_base64: "",
            expiration: new Date(Date.now() + 25 * 60 * 1000).toISOString(),
          },
          error: null,
        };
      }
      if (fnName === "check-payment") {
        return {
          data: {
            paid: true,
            status: "approved",
            link: {
              ...linkPendente,
              status: "pago",
              forma_pagamento: "pix",
              paid_at: "2026-12-03T19:05:00Z",
            },
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    renderPagarRoute("/pagar/link-123");

    expect(await screen.findByText(/Cobrança para Maria Silva/i)).toBeInTheDocument();
    expect(screen.getByText("Hidratação + Escova")).toBeInTheDocument();
    expect(await screen.findByText(pixCode)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cartão/i })).toBeInTheDocument();

    // Clica para verificar pagamento -> deve exibir comprovante confirmado
    fireEvent.click(screen.getByRole("button", { name: /Já paguei, verificar agora/i }));

    expect(await screen.findByText("Pagamento Confirmado!")).toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalledWith("Pagamento confirmado!");
  });

  it("exibe comprovante direto se o link já estiver pago", async () => {
    invokeMock.mockResolvedValueOnce({
      data: {
        ok: true,
        link: {
          id: "link-pago",
          cliente_nome: "Ana Costa",
          descricao: "Sinal Mechas",
          valor: 150,
          status: "pago",
          forma_pagamento: "cartao",
          paid_at: "2026-12-03T18:00:00Z",
        },
        public_key: null,
        gateway_methods: { pix: true, cartao: true, boleto: false },
      },
      error: null,
    });

    renderPagarRoute("/pagar/link-pago");

    expect(await screen.findByText("Pagamento Confirmado!")).toBeInTheDocument();
    expect(screen.getByText("Ana Costa")).toBeInTheDocument();
    expect(screen.getByText("Sinal Mechas")).toBeInTheDocument();
  });
});

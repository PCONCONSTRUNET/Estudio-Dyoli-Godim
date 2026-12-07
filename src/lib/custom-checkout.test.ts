import { describe, expect, it } from "vitest";
import {
  buildCustomPaymentLinkUrl,
  isValidCpfDigits,
  resolveAllowedMethods,
  translateMpStatusDetail,
} from "./custom-checkout";

describe("custom-checkout helpers", () => {
  it("gera URL pública personalizada no domínio do estúdio", () => {
    expect(buildCustomPaymentLinkUrl("abc-123")).toBe(
      "https://www.estudiodyoligodim.com.br/pagar/abc-123",
    );
    expect(buildCustomPaymentLinkUrl("abc-123", "https://custom.example.com/")).toBe(
      "https://custom.example.com/pagar/abc-123",
    );
  });

  it("resolve meios habilitados por allowed_methods ou fallback preference_id transparent:", () => {
    expect(
      resolveAllowedMethods(
        { allowed_methods: { pix: true, cartao: false, boleto: true } },
        { pix: true, cartao: true, boleto: false },
      ),
    ).toEqual({ pix: true, cartao: false, boleto: false });

    expect(
      resolveAllowedMethods(
        { preference_id: "transparent:pix,boleto" },
        { pix: true, cartao: true, boleto: true },
      ),
    ).toEqual({ pix: true, cartao: false, boleto: true });

    expect(
      resolveAllowedMethods(
        { preference_id: "transparent:pix,cartao|sinal" },
        { pix: true, cartao: true, boleto: true },
      ),
    ).toEqual({ pix: true, cartao: true, boleto: false });
  });

  it("valida dígitos verificadores de CPF para boleto", () => {
    expect(isValidCpfDigits("52998224725")).toBe(true);
    expect(isValidCpfDigits("529.982.247-25")).toBe(true);
    expect(isValidCpfDigits("11111111111")).toBe(false);
    expect(isValidCpfDigits("52998224720")).toBe(false);
    expect(isValidCpfDigits("123")).toBe(false);
  });

  it("traduz códigos de recusa do Mercado Pago para português amigável", () => {
    expect(translateMpStatusDetail("cc_rejected_insufficient_amount")).toContain("limite insuficiente");
    expect(translateMpStatusDetail("cc_rejected_bad_filled_security_code")).toContain("CVV");
    expect(translateMpStatusDetail(null)).toContain("Tente novamente");
  });
});

import { describe, expect, it } from "vitest";
import {
  formatWhatsappDisplay,
  formatWhatsappInput,
  isValidWhatsappNumber,
  normalizeWhatsappNumber,
  sameWhatsappNumber,
  sanitizeWhatsappForStorage,
} from "./phone";
import {
  normalizeWhatsapp,
  whatsappVariations,
} from "../../supabase/functions/_shared/bot-auth";
import {
  isValidWhatsappForApi,
  normalizeWhatsappForApi,
  sanitizeWhatsappStorage,
} from "../../supabase/functions/_shared/phone";

describe("Suporte universal a celulares BR, residenciais BR e internacionais", () => {
  it("normaliza o número internacional +45 176 23141791 sem adicionar 55 e sem truncar", () => {
    expect(normalizeWhatsappNumber("+45 176 23141791")).toBe("4517623141791");
    expect(normalizeWhatsappNumber("0045 176 23141791")).toBe("4517623141791");
    expect(normalizeWhatsappNumber("4517623141791")).toBe("4517623141791");
    expect(sanitizeWhatsappForStorage("+45 176 23141791")).toBe("+4517623141791");
    expect(formatWhatsappInput("+45 176 23141791")).toBe("+45 176 23141791");
    expect(formatWhatsappDisplay("+4517623141791")).toBe("+4517623141791");
    expect(formatWhatsappDisplay("+45 176 23141791")).toBe("+45 176 23141791");
    expect(isValidWhatsappNumber("+45 176 23141791")).toBe(true);
    expect(sameWhatsappNumber("+45 176 23141791", "4517623141791")).toBe(true);
  });

  it("preserva DDI de outros países inclusive os com 10 ou 11 dígitos (+1 EUA, +45 curto, +351 PT, +54 AR)", () => {
    expect(normalizeWhatsappNumber("+1 (305) 555-1234")).toBe("13055551234");
    expect(sanitizeWhatsappForStorage("+1 (305) 555-1234")).toBe("+13055551234");
    expect(normalizeWhatsappNumber("+45 12 34 56 78")).toBe("4512345678");
    expect(sanitizeWhatsappForStorage("+45 12 34 56 78")).toBe("+4512345678");
    expect(normalizeWhatsappNumber("+351 912 345 678")).toBe("351912345678");
    expect(normalizeWhatsappNumber("+54 9 11 1234 5678")).toBe("5491112345678");
    expect(isValidWhatsappNumber("+299 123456")).toBe(true);
  });

  it("mantém números residenciais / fixos brasileiros (2-5 após DDD) sem injetar o dígito 9", () => {
    expect(normalizeWhatsappNumber("(48) 3222-1111")).toBe("554832221111");
    expect(normalizeWhatsappNumber("554832221111")).toBe("554832221111");
    expect(normalizeWhatsappNumber("+55 (48) 3222-1111")).toBe("554832221111");
    expect(formatWhatsappInput("4832221111")).toBe("(48) 3222-1111");
    expect(formatWhatsappDisplay("554832221111")).toBe("(48) 3222-1111");
    expect(isValidWhatsappNumber("(48) 3222-1111")).toBe(true);

    // Também garante que bot-auth.ts não corrompa fixo com 9
    expect(normalizeWhatsapp("(48) 3222-1111")).toBe("554832221111");
    expect(normalizeWhatsapp("554832221111")).toBe("554832221111");
    expect(whatsappVariations("554832221111")).toContain("4832221111");
  });

  it("continua normalizando celulares BR (inclusive legado 8 dígitos iniciando em 6-9)", () => {
    expect(normalizeWhatsappNumber("(48) 93381-8601")).toBe("5548933818601");
    expect(formatWhatsappInput("48933818601")).toBe("(48) 93381-8601");
    expect(normalizeWhatsapp("4899184231")).toBe("5548999184231");
    expect(normalizeWhatsapp("+45 176 23141791")).toBe("4517623141791");
    expect(normalizeWhatsapp("+1 305 555 1234")).toBe("13055551234");
    expect(whatsappVariations("4517623141791")).toEqual(["4517623141791", "+4517623141791"]);
  });

  it("rejeita números inválidos ou curtos demais e mantém paridade com Edge Functions (_shared/phone.ts)", () => {
    expect(isValidWhatsappNumber("")).toBe(false);
    expect(isValidWhatsappNumber("12345")).toBe(false);
    expect(isValidWhatsappNumber("+1 123")).toBe(false);

    expect(normalizeWhatsappForApi("+45 176 23141791")).toBe("4517623141791");
    expect(normalizeWhatsappForApi("+1 (305) 555-1234")).toBe("13055551234");
    expect(normalizeWhatsappForApi("(48) 3222-1111")).toBe("554832221111");
    expect(sanitizeWhatsappStorage("+45 176 23141791")).toBe("+4517623141791");
    expect(sanitizeWhatsappStorage("(48) 3222-1111")).toBe("4832221111");
    expect(isValidWhatsappForApi("+45 176 23141791")).toBe(true);
    expect(isValidWhatsappForApi("+1 305 555 1234")).toBe(true);
    expect(isValidWhatsappForApi("(48) 3222-1111")).toBe(true);
  });
});

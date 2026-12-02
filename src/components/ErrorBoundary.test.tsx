import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ErrorBoundary from "./ErrorBoundary";
import { safeParseLocalStorageSet } from "@/lib/utils";
import * as clientModule from "@/integrations/supabase/client";

describe("Resiliência PWA (ErrorBoundary, localStorage e cliente Supabase)", () => {
  it("renderiza tela amigável de recuperação em vez de tela preta quando um componente falha", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Broken = () => {
      throw new Error("boom");
    };

    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>
    );

    expect(screen.getByText(/Algo deu errado na tela/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Recarregar aplicativo/i })).toBeInTheDocument();
    spy.mockRestore();
  });

  it("detecta erro de chunk desatualizado após deploy", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const ChunkBroken = () => {
      throw new Error("Failed to fetch dynamically imported module");
    };

    render(
      <ErrorBoundary>
        <ChunkBroken />
      </ErrorBoundary>
    );

    expect(screen.getByText(/Atualização disponível/i)).toBeInTheDocument();
    spy.mockRestore();
  });

  it("safeParseLocalStorageSet não lança erro quando o JSON salvo está corrompido", () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
      removeItem: (k: string) => map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    };
    vi.stubGlobal("localStorage", fakeStorage);
    const origDesc = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, value: fakeStorage });

    try {
      fakeStorage.setItem("broken_key", "{invalid-json");
      expect(safeParseLocalStorageSet("broken_key")).toEqual(new Set());
      fakeStorage.setItem("valid_key", JSON.stringify(["a", "b"]));
      expect(safeParseLocalStorageSet("valid_key")).toEqual(new Set(["a", "b"]));
    } finally {
      if (origDesc) Object.defineProperty(window, "localStorage", origDesc);
      vi.unstubAllGlobals();
    }
  });

  it("cliente Supabase não expõe supabaseAdmin, não envia header x-connection-encrypted e serializa auth lock sem deadlock", async () => {
    expect((clientModule as any).supabaseAdmin).toBeUndefined();
    const restHeaders = ((clientModule.supabase as any).rest?.headers || {}) as Record<string, string>;
    expect(restHeaders["x-connection-encrypted"]).toBeUndefined();

    // Verifica que múltiplas leituras de sessão concorrentes completam sem NavigatorLockAcquireTimeoutError
    const results = await Promise.all([
      clientModule.supabase.auth.getSession(),
      clientModule.supabase.auth.getSession(),
      clientModule.supabase.auth.getSession(),
    ]);
    for (const r of results) {
      expect(r.error).toBeNull();
    }
  });
});

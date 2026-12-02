import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

document.documentElement.lang = "pt-BR";

document.title = window.location.pathname.startsWith("/admin")
  ? "Dyoli Admin"
  : "Estúdio Dyoli Godim";

// Recarrega uma única vez se o PWA em background tentar importar chunk antigo após deploy
window.addEventListener("vite:preloadError", () => {
  try {
    const key = "dyoli_chunk_reload_at";
    const last = Number(sessionStorage.getItem(key) || "0");
    if (Date.now() - last > 15000) {
      sessionStorage.setItem(key, String(Date.now()));
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});

createRoot(document.getElementById("root")!).render(<App />);

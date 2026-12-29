import { cn } from "@/lib/utils";

const iniciais = (nome: string) => {
  const p = nome.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] || "?") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
};

const ClienteAvatar = ({ nome, className }: { nome: string; className?: string }) => (
  <div
    aria-hidden
    className={cn(
      "flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand to-brand/60 font-heading font-semibold text-white",
      className,
    )}
  >
    {iniciais(nome)}
  </div>
);

export default ClienteAvatar;

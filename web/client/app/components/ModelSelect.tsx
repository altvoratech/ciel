import { Cpu } from "lucide-react";
import type { Catalog } from "../api.ts";
import { NativeSelect } from "./ui/native-select.tsx";

type Props = { catalog: Catalog | null; disabled: boolean; onChange: (provider: string, id: string) => void };

// O valor é o índice no catálogo: ids de modelo podem conter qualquer caractere.
export function ModelSelect({ catalog, disabled, onChange }: Props) {
  const models = catalog?.models ?? [];
  const current = catalog?.current;
  const selected = current ? models.findIndex(m => m.provider === current.provider && m.id === current.id) : -1;
  const providers = [...new Set(models.map(m => m.provider))];
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Cpu aria-hidden className="size-4 shrink-0 text-accent" />
      <label htmlFor="model-select" className="sr-only">Modelo</label>
      <NativeSelect id="model-select" wrapperClassName="w-48 max-w-full" className="model-select border-accent/40 text-accent hover:border-accent"
        value={selected < 0 ? "" : String(selected)} disabled={disabled || models.length === 0}
        onChange={e => { const m = models[Number(e.target.value)]; if (m) onChange(m.provider, m.id); }}>
        {selected < 0 && <option value="">{catalog ? current ? `${current.provider}/${current.id}` : "Sem modelo" : "Modelo…"}</option>}
        {providers.map(provider => (
          <optgroup key={provider} label={provider}>
            {models.map((m, i) => m.provider === provider && <option key={i} value={i}>{m.name}</option>)}
          </optgroup>
        ))}
      </NativeSelect>
    </span>
  );
}

import { SlidersHorizontal } from "lucide-react";
import type { Mode } from "../api.ts";
import { NativeSelect } from "./ui/native-select.tsx";

type Props = { mode: Mode; disabled: boolean; onChange: (value: Mode) => void };

export function ModeSelect({ mode, disabled, onChange }: Props) {
  return (
    <span className="flex items-center gap-1.5">
      <SlidersHorizontal aria-hidden className="size-4 shrink-0 text-accent" />
      <label htmlFor="mode-select" className="sr-only">Modo</label>
      <NativeSelect id="mode-select" value={mode} disabled={disabled} onChange={e => onChange(e.target.value as Mode)}>
        <option value="analise">Análise</option>
        <option value="plan">Planejamento</option>
        <option value="build">Implementação</option>
      </NativeSelect>
    </span>
  );
}

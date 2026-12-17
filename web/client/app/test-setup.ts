import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Sem globals do Vitest, a limpeza automática do Testing Library não é registrada.
afterEach(() => {
  cleanup();
  localStorage.clear();
});

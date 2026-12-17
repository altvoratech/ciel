import schema from "./events.schema.json" with { type: "json" };

// Interpreta apenas o subconjunto usado pelo esquema versionado. Rejeita novas
// palavras-chave sem implementação, em vez de fingir que validou o documento.
function matches(value, rule) {
  for (const [key, spec] of Object.entries(rule)) {
    switch (key) {
      case "$schema": case "title": case "$defs": break;
      case "$ref":
        if (!matches(value, schema.$defs[spec.split("/").at(-1)])) return false;
        break;
      case "type": {
        const types = [spec].flat();
        const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        if (!types.includes(actual) && !(types.includes("integer") && Number.isInteger(value))) return false;
        break;
      }
      case "format":
        if (spec === "uuid") {
          if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)) return false;
        } else if (spec === "date-time") {
          if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) return false;
        } else throw new Error(`Formato desconhecido: ${spec}`);
        break;
      case "oneOf": if (spec.filter(branch => matches(value, branch)).length !== 1) return false; break;
      case "const": if (value !== spec) return false; break;
      case "enum": if (!spec.includes(value)) return false; break;
      case "minimum": if (value < spec) return false; break;
      case "minLength": if (typeof value === "string" && value.length < spec) return false; break;
      case "maxLength": if (typeof value === "string" && value.length > spec) return false; break;
      case "required": if (!spec.every(field => Object.hasOwn(value, field))) return false; break;
      case "properties":
        if (!Object.entries(spec).every(([field, sub]) => !Object.hasOwn(value, field) || matches(value[field], sub))) return false;
        break;
      default: throw new Error(`Palavra-chave desconhecida: ${key}`);
    }
  }
  return true;
}

export function isContractEvent(event) {
  if (!matches(event, schema)) return false;
  if (event.type === "approval_request") return event.chatId === event.chat;
  if (event.type === "approval_decision") {
    if (event.approved !== (event.outcome === "allow")) return false;
    const causes = { allow: ["user"], deny: ["user"], no_ui: ["none"], cancel: ["abort", "disconnect", "shutdown"] };
    return causes[event.outcome].includes(event.by);
  }
  return true;
}
export const knownEvents = new Set(schema.oneOf.flatMap(rule => {
  const type = rule.properties.type;
  return type.enum ?? [type.const];
}));

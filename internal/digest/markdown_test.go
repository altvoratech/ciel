package digest

import (
	"context"
	"errors"
	"strings"
	"testing"
)

const export = "# Projeto\n\n**Session ID:** ses_123\n**Created:** 12/16/2026, 7:13:03 PM\n**Updated:** 12/17/2026, 1:25:48 AM\n"
const user = "\n---\n\n## User\n\n"
const assistant = "\n---\n\n## Assistant\n\n"

func render(t *testing.T, src string) string {
	t.Helper()
	var out strings.Builder
	if err := Markdown(t.Context(), strings.NewReader(src), &out); err != nil {
		t.Fatal(err)
	}
	return out.String()
}

func TestTurnBoundaries(t *testing.T) {
	src := export + user + "Por que Go?\n" +
		assistant + "Vou verificar.\n\n**Tool: read**\n\n**Input:**\n```json\n{}\n```\n" +
		strings.Repeat("x", 200000) + "\nresultado privado\n## User\n" +
		assistant + "_Thinking:_\n\n**privado**\n\n_Thinking:_\n\n\n\n## Decisão\n\nPela latência.\n" +
		user + "Exemplo:\n~~~~md\n" + user + "falso\n~~~~\nFim.\n" +
		assistant + "Resposta intermediária\n" + assistant + "Resposta final\n" +
		user + "Pedido interrompido\n" + assistant + "**Tool: shell**\n\nresultado privado"
	got := render(t, src)
	if got != render(t, "\ufeff"+strings.ReplaceAll(src, "\n", "\r\n")) {
		t.Fatal("export equivalente produziu outro documento")
	}
	for _, want := range []string{"ses_123", "2026-12-17 01:25:48", "## Turno 01 · L9", "Por que Go?", "> ## Decisão", "Pela latência.", "Fim.", "Resposta final", "Pedido interrompido", "Sem resposta final"} {
		if !strings.Contains(got, want) {
			t.Errorf("faltou %q", want)
		}
	}
	if strings.Count(got, "\n## ") != 3 {
		t.Fatal("perdeu os limites de turno")
	}
	for _, unwanted := range []string{"Vou verificar", "intermediária", "privado", "Tool:", "Input:", "Thinking", "falso", "xxxx"} {
		if strings.Contains(got, unwanted) {
			t.Errorf("incluiu %q", unwanted)
		}
	}
}

func TestOmitAmbiguousReplies(t *testing.T) {
	for _, reply := range []string{
		"_Thinking:_\n\nprivado\n\noutro parágrafo privado\n\nresposta",
		"_Thinking:_\n\nprivado",
		"aviso\n\n_Thinking:_\n\nprivado",
	} {
		got := render(t, export+user+"pedido\n"+assistant+reply)
		if strings.Contains(got, "privado") || !strings.Contains(got, "Resposta omitida") || !strings.Contains(got, "pedido") {
			t.Fatal("limite incerto não sinalizado")
		}
	}
	got := render(t, export+user+"pedido\n"+assistant+"_Thinking:_\n\nprivado\n\n\ntexto público")
	if !strings.Contains(got, "texto público") || strings.Contains(got, "privado") {
		t.Fatal("separador extra não reconhecido")
	}
}

func TestSanitizeDialogueAndTitle(t *testing.T) {
	src := strings.Replace(export, "Projeto", "Projeto de privado@example.org", 1) +
		user + "Ver /home/privado/repo e /Users/privado/repo\nCIEL_API_KEY=privado\n" +
		"```bash\nconteúdo privado\n```\n-----BEGIN RSA PRIVATE KEY-----\nprivado\n-----END RSA PRIVATE KEY-----\n" +
		assistant + "Authorization: Bearer privado\n{\"access_token\":\"privado\"}\npostgres://nome:privado@host/db\n" +
		"senha = 'privado'\nghp_privado00000\nEsta linha fica."
	got := render(t, src)
	if strings.Contains(got, "privado") || strings.Count(got, "~/repo") != 2 || !strings.Contains(got, "Esta linha fica.") {
		t.Fatal("sanitização incorreta")
	}
}

func TestInvalidExportWritesNothing(t *testing.T) {
	for _, src := range []string{"", "# privado\n\ntexto", export, export + assistant + "privado",
		export + user + "pedido" + assistant + "ok" + user + "```md\nprivado"} {
		var out strings.Builder
		err := Markdown(t.Context(), strings.NewReader(src), &out)
		if err == nil || out.Len() != 0 || strings.Contains(err.Error(), "privado") {
			t.Fatal("export inválido aceito ou exposto")
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	var out strings.Builder
	if err := Markdown(ctx, strings.NewReader(export+user+"pedido"), &out); !errors.Is(err, context.Canceled) || out.Len() != 0 {
		t.Fatal("cancelamento ignorado")
	}
}

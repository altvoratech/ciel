package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectPaths(t *testing.T) {
	home := t.TempDir()
	t.Chdir(home)
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CIEL_CODING_AGENT_DIR", "")
	t.Setenv("CIEL_CODING_AGENT_SESSION_DIR", "")
	p, err := CurrentProject()
	if err != nil || p.Profile != filepath.Join(home, ".ciel", "agent") {
		t.Fatalf("%+v %v", p, err)
	}
	dir, err := p.SessionDir("")
	if err != nil || filepath.Dir(dir) != filepath.Join(p.Profile, "sessions") || !strings.HasSuffix(dir, "--") {
		t.Fatalf("pasta padrão: %q %v", dir, err)
	}
	t.Setenv("CIEL_CODING_AGENT_DIR", "~/profile")
	p, err = CurrentProject()
	if err != nil || p.Profile != filepath.Join(home, "profile") {
		t.Fatal(p, err)
	}
	if err := os.Mkdir(p.Profile, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p.Profile, "settings.json"), []byte(`{"sessionDir":"~/global"}`), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ flag, env, want string }{
		{"", "", "global"}, {"", "~/env", "env"}, {"~/explicit", "~/env", "explicit"},
	} {
		t.Setenv("CIEL_CODING_AGENT_SESSION_DIR", tc.env)
		if got, err := p.SessionDir(tc.flag); err != nil || got != filepath.Join(home, tc.want) {
			t.Fatalf("%v: %q %v", tc, got, err)
		}
	}
}

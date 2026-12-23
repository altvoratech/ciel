package memory

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
)

func TestNotesArePrivateAndScoped(t *testing.T) {
	ctx := t.Context()
	base := t.TempDir()
	p := config.Project{Profile: t.TempDir(), CWD: filepath.Join(base, "a-b")}
	store, err := Open(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{" ", "a\x00b", "\xff", strings.Repeat("x", MaxBytes+1)} {
		if err := store.Set(ctx, "test", value); err == nil {
			t.Fatal("nota inválida aceita")
		}
	}
	if err := store.Set(ctx, "../other", "nota"); err == nil {
		t.Fatal("chave inválida aceita")
	}
	for _, text := range []string{"versão antiga", "nova\nversão"} {
		if err := store.Set(ctx, "build", text); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		for _, path := range []string{p.DataDir(), filepath.Join(p.DataDir(), "memory.sqlite")} {
			if info, err := os.Stat(path); err != nil || info.Mode().Perm()&0077 != 0 {
				t.Fatalf("permissões: %v %v", info, err)
			}
		}
	}
	for _, other := range []config.Project{
		{Profile: p.Profile, CWD: filepath.Join(base, "a", "b")},
		{Profile: t.TempDir(), CWD: p.CWD},
	} {
		s, err := Open(ctx, other)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.Get(ctx, "build"); err == nil {
			t.Fatal("nota de outro escopo visível")
		}
		s.Close()
	}
	s, err := Open(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if value, err := s.Get(ctx, "build"); err != nil || value != "nova\nversão" {
		t.Fatalf("valor recuperado: %q %v", value, err)
	}
	if err := s.Delete(ctx, "build"); err != nil {
		t.Fatal(err)
	}
	if keys, err := s.Keys(ctx); err != nil || len(keys) != 0 {
		t.Fatalf("chaves: %v %v", keys, err)
	}
}

func TestConcurrentWriters(t *testing.T) {
	ctx := t.Context()
	p := config.Project{Profile: t.TempDir(), CWD: t.TempDir()}
	var group sync.WaitGroup
	for n := range 8 {
		group.Go(func() {
			s, err := Open(ctx, p)
			if err != nil {
				t.Error(err)
				return
			}
			defer s.Close()
			if err := s.Set(ctx, fmt.Sprintf("note-%d", n), "value"); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	s, err := Open(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if keys, err := s.Keys(ctx); err != nil || len(keys) != 8 {
		t.Fatalf("perdeu notas: %v %v", keys, err)
	}
}

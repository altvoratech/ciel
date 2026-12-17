package storage

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRejectInvalidDatabaseWithoutReplacingIt(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	path := filepath.Join(dir, "notes.sqlite")
	const schema = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY)"
	const broken = "bad database bytes that must survive a failed open"
	if err := os.WriteFile(path, []byte(broken), 0600); err != nil {
		t.Fatal(err)
	}
	if db, err := Open(ctx, path, schema); err == nil {
		db.Close()
		t.Fatal("arquivo corrompido aceito")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != broken {
		t.Fatal("arquivo corrompido substituído")
	}
	if _, err := Open(ctx, filepath.Join(path, "child"), schema); err == nil {
		t.Fatal("diretório inválido aceito")
	}
	if _, err := Open(ctx, dir, schema); err == nil {
		t.Fatal("diretório aceito como banco")
	}
}

func TestRejectDatabaseSymlink(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	target := filepath.Join(dir, "project?#%.sqlite")
	const schema = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY)"
	db, err := Open(ctx, target, schema)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "other.sqlite")
	if err := os.Symlink(target, link); err != nil {
		t.Skip(err)
	}
	if alias, err := Open(ctx, link, schema); err == nil {
		alias.Close()
		t.Fatal("outro projeto pôde abrir o banco por link")
	}
}

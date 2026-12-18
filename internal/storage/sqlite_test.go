package storage

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strconv"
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

func TestConvertAndCompactFreedPages(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "map.sqlite")
	const schema = "CREATE TABLE IF NOT EXISTS facts (path TEXT PRIMARY KEY, data BLOB NOT NULL)"
	// A file from before incremental vacuum: plain auto_vacuum=NONE with many freed pages.
	legacy, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.ExecContext(ctx, schema); err != nil {
		t.Fatal(err)
	}
	fill := func(db *sql.DB) {
		for i := range 400 {
			if _, err := db.ExecContext(ctx, "INSERT OR REPLACE INTO facts VALUES(?, zeroblob(4000))", strconv.Itoa(i)); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := db.ExecContext(ctx, "DELETE FROM facts"); err != nil {
			t.Fatal(err)
		}
	}
	fill(legacy)
	legacy.Close()
	before, _ := os.Stat(path)
	db, err := Open(ctx, path, schema)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	pragma := func(name string) int {
		var v int
		if err := db.QueryRowContext(ctx, "PRAGMA "+name).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	after, _ := os.Stat(path)
	if pragma("auto_vacuum") != 2 || after.Size() >= before.Size()/4 {
		t.Fatal(pragma("auto_vacuum"), before.Size(), after.Size())
	}
	fill(db)
	if pragma("freelist_count")*4 <= pragma("page_count") {
		t.Fatal("expected freed pages before compaction")
	}
	if err := Compact(ctx, db); err != nil {
		t.Fatal(err)
	}
	if free := pragma("freelist_count"); free != 0 {
		t.Fatal(free)
	}
}

func TestIncrementalReturnsCanceledContextError(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	const schema = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY)"
	legacy, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.ExecContext(ctx, schema); err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if db, err := Open(canceled, path, schema); err == nil {
		db.Close()
		t.Fatal("esperado erro para contexto cancelado")
	} else if !errors.Is(err, context.Canceled) {
		t.Fatalf("esperado context.Canceled, obtido %v", err)
	}
}

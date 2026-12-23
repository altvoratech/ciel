package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/executor"
	"github.com/altvoratech/ciel/internal/projectmap"
)

func TestInventoryLosesDaemon(t *testing.T) {
	bin := "../../../bin/pi-env"
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	if _, err := os.Stat(bin); os.IsNotExist(err) {
		t.Skip("requires npm run build:native")
	}
	root := t.TempDir()
	for _, name := range []string{"src", "dist", ".git"} {
		if err := os.Mkdir(filepath.Join(root, name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name, "file"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	filtered, err := projectmap.ScannerFiles(ctx, filepath.Dir(bin), config.Project{CWD: root, Profile: filepath.Join(root, "src")})
	if err != nil || len(filtered) != 0 {
		t.Fatal(filtered, err)
	}
	client, err := executor.Start(ctx, bin)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	list := projectmap.WatchInventory(ctx, cancel, client, root)
	names, _, err := list(ctx)
	if err != nil || !slices.Equal(names, []string{"src/file"}) {
		t.Fatal(names, err)
	}
	client.Close()
	<-ctx.Done()
	if ctx.Err() != context.Canceled {
		t.Fatal(ctx.Err())
	}
	if _, _, err := list(ctx); err == nil {
		t.Fatal("returned inventory after disconnect")
	}
}

func TestCancelAndReuse(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started := make(chan struct{})
	first := true
	list := func(ctx context.Context) ([]string, uint64, error) {
		if first {
			first = false
			close(started)
			<-ctx.Done()
			return nil, 0, ctx.Err()
		}
		return nil, 1, nil
	}
	idx, err := projectmap.Open(ctx, config.Project{CWD: t.TempDir(), Profile: t.TempDir()}, list)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	in, send := io.Pipe()
	receive, out := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer out.Close()
		defer in.Close()
		serve(ctx, idx, in, out)
	}()
	defer func() {
		send.Close()
		receive.Close()
		cancel()
		<-done
	}()
	write := func(id uint32, kind byte) {
		t.Helper()
		frame := executor.Frame{ID: id, Kind: kind, JSON: []byte(`{"action":"overview"}`)}
		if err := frame.Write(send); err != nil {
			t.Fatal(err)
		}
	}
	write(2, executor.Request)
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	write(2, executor.Cancel)
	reply, err := executor.ReadFrame(receive)
	if err != nil || reply.ID != 2 || reply.Kind != executor.Failure {
		t.Fatal(reply, err)
	}
	write(3, executor.Request)
	reply, err = executor.ReadFrame(receive)
	if err != nil || reply.ID != 3 || reply.Kind != executor.Result {
		t.Fatal(reply, err)
	}
}

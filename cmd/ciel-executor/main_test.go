package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"testing"

	"github.com/altvoratech/ciel/internal/executor"
)

func TestMain(m *testing.M) {
	if len(os.Args) == 4 && os.Args[1] == "serve" {
		fmt.Println("PI-ENV " + os.Args[3])
		for {
			f, err := executor.ReadFrame(os.Stdin)
			if err != nil {
				return
			}
			if f.ID == 1 {
				f.JSON = json.RawMessage(`{"protocol":1,"version":"test","features":["process"]}`)
			}
			f.Kind = executor.Result
			if f.Write(os.Stdout) != nil {
				return
			}
		}
	}
	os.Exit(m.Run())
}

func TestServe(t *testing.T) {
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	client, err := executor.Start(t.Context(), os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	in, send := io.Pipe()
	receive, out := io.Pipe()
	defer send.Close()
	defer receive.Close()
	ended := make(chan error, 1)
	go func() { ended <- serve(client, in, out); out.Close(); in.Close() }()
	f := executor.Frame{Kind: executor.Request, ID: 2, JSON: json.RawMessage(`{"op":"write"}`), Payload: bytes.Repeat([]byte{0, 255, 1}, 100000)}
	if err := f.Write(send); err != nil {
		t.Fatal(err)
	}
	got, err := executor.ReadFrame(receive)
	if err != nil || got.Kind != executor.Result || got.ID != 2 || !bytes.Equal(got.Payload, f.Payload) {
		t.Fatal(err, got.ID)
	}
	// Client requests cannot reuse the bridge's hello ID.
	f.ID = 1
	if err := f.Write(send); err != nil {
		t.Fatal(err)
	}
	if err := <-ended; err == nil || errors.Is(err, io.EOF) {
		t.Fatal(err)
	}
}

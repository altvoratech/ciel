package executor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// The test binary doubles as a daemon, including the point between commit and ack.
func TestMain(m *testing.M) {
	if len(os.Args) == 4 && os.Args[1] == "serve" {
		os.Exit(fixture(os.Args[3]))
	}
	os.Exit(m.Run())
}

func fixture(token string) int {
	fmt.Println(string(bytes.Repeat([]byte{'x'}, 8192)) + "\nPI-ENV " + token)
	if _, err := ReadFrame(os.Stdin); err != nil {
		return 1
	}
	info := `{"protocol":1,"features":["process"],"version":"test"}`
	switch os.Getenv("CIEL_FIXTURE") {
	case "version":
		info = `{"protocol":2,"version":"test","features":["process"]}`
	case "missing":
		info = `{"protocol":1,"version":"test"}`
	case "stall":
		io.Copy(io.Discard, os.Stdin)
		return 0
	}
	send := func(kind byte, id uint32, metadata string, payload []byte) {
		if err := (Frame{kind, id, json.RawMessage(metadata), payload}).Write(os.Stdout); err != nil {
			os.Exit(1)
		}
	}
	send(ping, 0, "{}", nil)
	send(Result, 1, info, nil)
	for {
		f, err := ReadFrame(os.Stdin)
		if err != nil {
			return 0
		}
		if f.Kind == ping {
			send(ping, 0, "{}", nil)
			continue
		}
		if f.Kind == Cancel {
			send(Failure, f.ID, `{"code":"aborted"}`, nil)
			continue
		}
		switch string(f.JSON) {
		case `{"op":"process"}`:
			send(Event, f.ID, `{"kind":"output"}`, []byte("partial"))
		case `{"op":"wrong"}`:
			send(Result, 2000, "{}", nil)
		case `{"op":"write"}`:
			file, err := os.OpenFile(os.Getenv("CIEL_EFFECT"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
			if err != nil {
				return 1
			}
			file.Write(f.Payload)
			file.Close()
			return 0
		default:
			send(Result, f.ID, "{}", f.Payload)
		}
	}
}

func fake(t *testing.T, mode string) *Client {
	t.Helper()
	t.Setenv("CIEL_FIXTURE", mode)
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	c, err := Start(t.Context(), os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func TestHandshake(t *testing.T) {
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	for _, mode := range []string{"version", "missing", "stall"} {
		t.Setenv("CIEL_FIXTURE", mode)
		ctx, cancel := context.WithTimeout(t.Context(), 500*time.Millisecond)
		_, err := Start(ctx, os.Args[0])
		cancel()
		if err == nil {
			t.Fatal(mode)
		}
	}
	if _, err := Start(t.Context(), filepath.Join(t.TempDir(), "none")); err == nil {
		t.Fatal("missing executable accepted")
	}
}

// Simulate both a silent daemon and one that stops reading, without wall-clock waits.
func TestKeepAlive(t *testing.T) {
	for _, mode := range []string{"silent", "blocked"} {
		t.Run(mode, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				r, w := io.Pipe()
				defer r.Close()
				defer w.Close()
				c := &Client{input: w, stop: stop}
				start := time.Now()
				c.seen.Store(start.Unix())
				go c.keepAlive(ctx)
				want := 35 * time.Second
				if mode == "silent" {
					for n := 1; n <= 5; n++ {
						f, err := ReadFrame(r)
						if err != nil || f.Kind != ping || f.ID != 0 || time.Since(start) != time.Duration(n)*5*time.Second {
							t.Fatal(n, f, err)
						}
					}
					want = 30 * time.Second
				}
				<-ctx.Done()
				if elapsed := time.Since(start); elapsed != want {
					t.Fatalf("disconnected after %v, want %v", elapsed, want)
				}
			})
		})
	}
}

func TestMultiplex(t *testing.T) {
	c := fake(t, "echo")
	start := Frame{Kind: Request, ID: 2, JSON: json.RawMessage(`{"op":"process"}`)}
	if err := c.Send(start); err != nil {
		t.Fatal(err)
	}
	if err := c.Send(start); !errors.Is(err, errFrame) {
		t.Fatal(err)
	}
	f, err := c.Receive()
	if err != nil || f.Kind != Event || string(f.Payload) != "partial" {
		t.Fatal(f, err)
	}
	var wg sync.WaitGroup
	for id := uint32(3); id < 35; id++ {
		wg.Go(func() {
			err := c.Send(Frame{Request, id, json.RawMessage(`{}`), bytes.Repeat([]byte{0, 255, byte(id)}, 2048)})
			if err != nil {
				t.Error(err)
			}
		})
	}
	for range 32 {
		f, err := c.Receive()
		if err != nil || f.Kind != Result || !bytes.Equal(f.Payload, bytes.Repeat([]byte{0, 255, byte(f.ID)}, 2048)) {
			t.Fatal(f.ID, err)
		}
	}
	wg.Wait()
	cancel := Frame{Kind: Cancel, ID: 2, JSON: json.RawMessage(`{}`)}
	if err := c.Send(cancel); err != nil {
		t.Fatal(err)
	}
	f, err = c.Receive()
	if err != nil || f.ID != 2 || f.Kind != Failure {
		t.Fatal(f, err)
	}
	if err := c.Send(cancel); err != nil {
		t.Fatal(err)
	}
	c.Close()
	select {
	case <-c.Done():
	default:
		t.Fatal("Close returned before daemon exit")
	}
	if err := c.Send(start); !errors.Is(err, ErrLost) {
		t.Fatal(err)
	}
}

func TestLostAfterWrite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "effect")
	t.Setenv("CIEL_EFFECT", path)
	c := fake(t, "drop")
	if err := c.Send(Frame{Request, 2, json.RawMessage(`{"op":"write"}`), []byte("once")}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Receive(); !errors.Is(err, ErrLost) {
		t.Fatal(err)
	}
	c.Close()
	if data, err := os.ReadFile(path); err != nil || string(data) != "once" {
		t.Fatal(string(data), err)
	}
}

func TestBadFrame(t *testing.T) {
	for _, header := range [][]byte{{0, 0, 0, 6}, {1, 0, 0, 1}} {
		if _, err := ReadFrame(bytes.NewReader(header)); !errors.Is(err, errFrame) {
			t.Fatal(err)
		}
	}
	for _, data := range [][]byte{
		{0, 0, 0, 9, 2, 0, 0, 0, 1, 0, 0, 0, 2},
		{0, 0, 0, 11, 2, 0, 0, 0, 1, 0, 0, 0, 2, '[', ']'},
		{0, 0, 0, 11, 2, 0, 0, 0, 1, 0, 0, 0, 2, '{', '?'},
		{0, 0, 0, 11, 2, 0, 0, 0, 1, 0, 0, 0, 2, '{'},
		{0, 0, 0, 11, 2},
	} {
		if _, err := ReadFrame(bytes.NewReader(data)); err == nil {
			t.Fatal(data)
		}
	}
	c := fake(t, "wrong")
	if err := c.Send(Frame{Request, 2, json.RawMessage(`{"op":"wrong"}`), nil}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Receive(); !errors.Is(err, errFrame) {
		t.Fatal(err)
	}
}

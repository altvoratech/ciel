// Session-owned project map. Only the parent supplies the cwd and profile.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/executor"
	"github.com/altvoratech/ciel/internal/projectmap"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		// The parent shows this line in place of a generic lost-connection error.
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	p, err := config.CurrentProject()
	if err != nil {
		return err
	}
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	name := "pi-env"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	client, err := executor.Start(ctx, filepath.Join(filepath.Dir(bin), "..", "packages", "env", "daemon", "target", "debug", name))
	if err != nil {
		return fmt.Errorf("start pi-env: %w", err)
	}
	defer client.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	list := inventory(ctx, cancel, client, p.CWD)
	idx, err := projectmap.Open(ctx, p, list)
	if err != nil {
		return fmt.Errorf("open project map: %w", err)
	}
	defer idx.Close()
	serve(ctx, idx, os.Stdin, os.Stdout)
	return nil
}

func inventory(ctx context.Context, stop context.CancelFunc, client *executor.Client, root string) projectmap.Inventory {
	target := map[string]any{"path": root, "recursive": true, "exclude": map[string]any{"hidden": false, "names": projectmap.Excluded}}
	watch, _ := json.Marshal(map[string]any{"op": "watch", "targets": []any{target}})
	list, _ := json.Marshal(map[string]any{"op": "listFiles", "path": root, "exclude": projectmap.Excluded, "maxEntries": 150000, "maxBytes": 12 << 20, "timeoutMs": 30000})
	var generation atomic.Uint64
	frames := make(chan executor.Frame)
	go func() {
		defer stop()
		if client.Send(executor.Frame{ID: 2, Kind: executor.Request, JSON: watch}) != nil {
			return
		}
		for {
			f, err := client.Receive()
			if err != nil {
				return
			}
			if f.ID == 2 {
				var event struct {
					Kind, Mode string
					Overflow   bool
				}
				if f.Kind != executor.Event || json.Unmarshal(f.JSON, &event) != nil || event.Kind == "error" || event.Overflow || event.Mode == "polling" {
					generation.Store(0)
				} else if event.Kind == "ready" || generation.Load() != 0 {
					generation.Add(1)
				}
				continue
			}
			select {
			case frames <- f:
			case <-ctx.Done():
				return
			}
		}
	}()
	id := uint32(2)
	return func(request context.Context) ([]string, uint64, error) {
		before := generation.Load()
		id++
		if err := client.Send(executor.Frame{ID: id, Kind: executor.Request, JSON: list}); err != nil {
			return nil, 0, err
		}
		for {
			select {
			case <-request.Done():
				_ = client.Send(executor.Frame{ID: id, Kind: executor.Cancel, JSON: json.RawMessage(`{}`)})
				return nil, 0, request.Err()
			case <-ctx.Done():
				return nil, 0, executor.ErrLost
			case f := <-frames:
				if f.ID != id {
					continue
				} // late reply to a cancelled walk
				var result struct {
					Truncated bool
					Count     int
				}
				if f.Kind != executor.Result || json.Unmarshal(f.JSON, &result) != nil || result.Truncated ||
					result.Count < 0 || result.Count > 150000 || bytes.Count(f.Payload, []byte{0}) != result.Count {
					return nil, 0, errors.New("incomplete project inventory")
				}
				names := make([]string, 0, result.Count)
				for record := range bytes.SplitSeq(f.Payload, []byte{0}) {
					if len(record) > 1 && record[0] == 'f' {
						names = append(names, string(record[1:]))
					}
				}
				return names, before, nil
			}
		}
	}
}

// Keep reading cancellations during long parses. The parent queues queries.
func serve(ctx context.Context, index *projectmap.Index, in io.Reader, out io.Writer) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	requests := make(chan executor.Frame)
	go func() {
		defer stop()
		reader := bufio.NewReader(in)
		for {
			f, err := executor.ReadFrame(reader)
			if err != nil {
				return
			}
			select {
			case requests <- f:
			case <-ctx.Done():
				return
			}
		}
	}()
	var current uint32
	var cancel context.CancelFunc
	var done chan executor.Frame
	defer func() {
		if done != nil {
			cancel()
			<-done
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case f := <-requests:
			if f.Kind == executor.Cancel {
				if f.ID == current && done != nil {
					cancel()
				}
				continue
			}
			if done != nil || f.Kind != executor.Request {
				return
			}
			current = f.ID
			work, finish := context.WithTimeout(ctx, 2*time.Minute)
			cancel = finish
			done = make(chan executor.Frame)
			go func() {
				defer finish()
				var q projectmap.Query
				var data []byte
				err := json.Unmarshal(f.JSON, &q)
				if err == nil {
					data, err = index.Run(work, q)
				}
				reply := executor.Frame{ID: f.ID, Kind: executor.Result, JSON: data}
				if err != nil {
					reply.Kind = executor.Failure
					reply.JSON, _ = json.Marshal(map[string]string{"code": "map", "message": err.Error()})
				}
				done <- reply
			}()
		case reply := <-done:
			cancel()
			done = nil
			if reply.Write(out) != nil {
				return
			}
		}
	}
}

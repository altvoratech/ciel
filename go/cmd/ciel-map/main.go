// Session-owned project map. Only the parent supplies the cwd and profile.
package main

import (
	"bufio"

	"context"
	"encoding/json"

	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"

	"syscall"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/executor"
	"github.com/altvoratech/ciel/internal/mapreport"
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
	if len(os.Args) == 2 && os.Args[1] == "inventory" {
		names, err := projectmap.ScannerFiles(ctx, filepath.Dir(bin), p)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(names)
	}
	client, err := projectmap.StartDaemon(ctx, filepath.Dir(bin))
	if err != nil {
		return err
	}
	defer client.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	list := projectmap.WatchInventory(ctx, cancel, client, p.CWD)
	idx, err := projectmap.Open(ctx, p, list)
	if err != nil {
		return fmt.Errorf("open project map: %w", err)
	}
	defer idx.Close()
	serve(ctx, idx, os.Stdin, os.Stdout)
	return nil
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
					data, err = mapreport.Run(work, index, q)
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

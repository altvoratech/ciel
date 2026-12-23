// Private bridge. One AgentSession connection owns exactly one daemon generation.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/altvoratech/ciel/internal/executor"
	"github.com/altvoratech/ciel/internal/tasklist"
)

// Task changes are bounded, stateless requests. They do not require pi-env.
func applyTasks(in io.Reader, out io.Writer) error {
	var request struct {
		State  tasklist.Snapshot `json:"state"`
		Change tasklist.Change   `json:"change"`
	}
	decoder := json.NewDecoder(io.LimitReader(in, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		return err
	}
	next, err := request.State.Apply(request.Change, time.Now())
	if err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(next)
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--tasklist" {
		if err := applyTasks(os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	bin, err := os.Executable()
	if err != nil {
		os.Exit(1)
	}
	name := "pi-env"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(filepath.Dir(bin), name)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	client, err := executor.Start(ctx, path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	err = serve(client, os.Stdin, os.Stdout)
	client.Close()
	if err != nil && !errors.Is(err, io.EOF) {
		os.Exit(1)
	}
}

func serve(client *executor.Client, in io.Reader, out io.Writer) error {
	ended := make(chan error, 2)
	go func() {
		reader := bufio.NewReader(in)
		for {
			f, err := executor.ReadFrame(reader)
			if err == nil {
				if f.ID <= 1 || f.Kind != executor.Request && f.Kind != executor.Cancel {
					err = errors.New("unexpected client frame")
				} else {
					err = client.Send(f)
				}
			}
			if err != nil {
				ended <- err
				return
			}
		}
	}()
	go func() {
		for {
			f, err := client.Receive()
			if err == nil {
				err = f.Write(out)
			}
			if err != nil {
				ended <- err
				return
			}
		}
	}()
	select {
	case err := <-ended:
		return err
	case <-client.Done():
		return executor.ErrLost
	}
}

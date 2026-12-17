package executor

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

type Info struct {
	Protocol int      `json:"protocol"`
	Version  string   `json:"version"`
	Features []string `json:"features"`
	PID      int      `json:"pid"`
}

// Client supports concurrent senders and one receiver. A blocked receiver
// backpressures the daemon instead of queueing unbounded command output.
type Client struct {
	Info    Info
	input   io.WriteCloser
	output  *bufio.Reader
	writer  sync.Mutex
	pending sync.Map
	seen    atomic.Int64
	stop    context.CancelFunc
	done    chan struct{}
}

var ErrLost = errors.New("executor lost; operation outcome unknown, check state before retrying")

func Start(ctx context.Context, path string) (*Client, error) {
	var nonce [16]byte
	rand.Read(nonce[:])
	token := hex.EncodeToString(nonce[:])
	cmd := exec.Command(path, "serve", "--token", token)
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		input.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	life, stop := context.WithCancel(ctx)
	c := &Client{input: input, output: bufio.NewReader(out), stop: stop, done: make(chan struct{})}
	go func() {
		defer close(c.done)
		<-life.Done()
		// EOF lets Rust terminate its process groups before exiting.
		timer := time.AfterFunc(2*time.Second, func() { _ = cmd.Process.Kill() })
		defer timer.Stop()
		input.Close()
		out.Close()
		_ = cmd.Wait()
	}()
	timer := time.AfterFunc(5*time.Second, stop)
	defer timer.Stop()
	if err := c.hello(token); err != nil {
		c.Close()
		return nil, err
	}
	go c.keepAlive(life)
	return c, nil
}

func (c *Client) hello(token string) error {
	marker := []byte("PI-ENV " + token + "\n")
	for total := 0; ; {
		line, err := c.output.ReadSlice('\n')
		total += len(line)
		if total > 1<<20 || err != nil && err != bufio.ErrBufferFull {
			return ErrLost
		}
		if bytes.Equal(line, marker) {
			break
		}
	}
	if err := c.Send(Frame{Kind: Request, ID: 1, JSON: json.RawMessage(`{"op":"hello","protocol":1}`)}); err != nil {
		return err
	}
	f, err := c.Receive()
	if err != nil {
		return err
	}
	if f.Kind != Result || json.Unmarshal(f.JSON, &c.Info) != nil || c.Info.Protocol != 1 || c.Info.Version == "" || !slices.Contains(c.Info.Features, "process") {
		return errors.New("incompatible pi-env: expected protocol 1 with process")
	}
	return nil
}

func (c *Client) keepAlive(ctx context.Context) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			if now.Unix()-c.seen.Load() >= 30 {
				c.stop()
				return
			}
			// Even a blocked pipe must not keep a stalled daemon alive.
			timer := time.AfterFunc(30*time.Second, c.stop)
			err := c.Send(Frame{Kind: ping, JSON: json.RawMessage(`{}`)})
			timer.Stop()
			if err != nil {
				return
			}
		}
	}
}

// Send registers a request before writing it. Late cancels are harmless.
func (c *Client) Send(f Frame) error {
	c.writer.Lock()
	defer c.writer.Unlock()
	switch f.Kind {
	case Request:
		if f.ID == 0 {
			return errFrame
		}
		if _, exists := c.pending.LoadOrStore(f.ID, struct{}{}); exists {
			return errFrame
		}
	case Cancel:
		if _, exists := c.pending.Load(f.ID); !exists {
			return nil
		}
	case ping:
	default:
		return errFrame
	}
	if err := f.Write(c.input); err != nil {
		c.stop()
		return ErrLost
	}
	return nil
}

// Receive yields progress until exactly one terminal frame for each ID.
func (c *Client) Receive() (Frame, error) {
	for {
		f, err := ReadFrame(c.output)
		if err != nil {
			c.stop()
			return Frame{}, ErrLost
		}
		c.seen.Store(time.Now().Unix())
		switch f.Kind {
		case ping:
			if f.ID == 0 {
				continue
			}
		case Result, Failure:
			if _, ok := c.pending.LoadAndDelete(f.ID); ok {
				return f, nil
			}
		case Event:
			if _, ok := c.pending.Load(f.ID); ok {
				return f, nil
			}
		}
		c.stop()
		return Frame{}, errFrame
	}
}

func (c *Client) Close() {
	c.stop()
	<-c.done
}

// Done closes after the daemon has been reaped, even if the caller's output pipe is blocked.
func (c *Client) Done() <-chan struct{} {
	return c.done
}

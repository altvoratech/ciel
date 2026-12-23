// Package rpc controla uma sessão do runtime TypeScript por JSONL.
package rpc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"time"
)

type Options struct {
	Continue  bool
	NoSession bool
	Model     string
}

type command struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	Message   string `json:"message,omitempty"`
	Mode      string `json:"mode,omitempty"`
	Provider  string `json:"provider,omitempty"`
	ModelID   string `json:"modelId,omitempty"`
	Decision  string `json:"decision,omitempty"`
	Cancelled bool   `json:"cancelled,omitempty"`
}

type record struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Error   string          `json:"error"`
	Data    json.RawMessage `json:"data"`
	raw     json.RawMessage
}

type request struct {
	records chan record
	done    chan struct{}
}

// Client multiplexa comandos. Eventos sem ID pertencem ao único turno ativo.
type Client struct {
	mu      sync.Mutex
	next    uint64
	pending map[string]*request
	turn    *request
	writes  chan command
	grace   time.Duration

	once    sync.Once
	stopped chan struct{}
	err     error
	exited  chan struct{}
	waitErr error
}

// Start inicia o RPC sem carregar extensões. O chamador deve executar Close.
func Start(entry string, options Options) (*Client, error) {
	if _, err := os.Stat(entry); err != nil {
		return nil, fmt.Errorf("compile o runtime com npm run build: %w", err)
	}
	args := []string{entry, "--no-extensions"}
	switch {
	case options.Continue && options.NoSession:
		return nil, errors.New("--continue e --no-session são incompatíveis")
	case options.Continue:
		args = append(args, "--continue")
	case options.NoSession:
		args = append(args, "--no-session")
	}
	if options.Model != "" {
		args = append(args, "--model", options.Model)
	}
	cmd := exec.Command("node", args...)
	// This client consumes events but has no dialog response channel.
	cmd.Env = append(os.Environ(), "CIEL_RPC_HEADLESS=1")
	cmd.Stderr = os.Stderr
	isolateSignals(cmd)
	return start(cmd, 2*time.Second)
}

func start(cmd *exec.Cmd, grace time.Duration) (*Client, error) {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("iniciar RPC: %w", err)
	}
	c := &Client{
		pending: make(map[string]*request),
		writes:  make(chan command),
		grace:   grace,
		stopped: make(chan struct{}),
		exited:  make(chan struct{}),
	}
	go c.write(stdin)
	go func() {
		c.stop(c.read(stdout))
		c.waitErr = cmd.Wait()
		close(c.exited)
	}()
	go func() {
		<-c.stopped
		// EOF pede ao runtime que descarregue a sessão antes de sair.
		timer := time.AfterFunc(grace, func() {
			cmd.Process.Kill()
			stdout.Close()
		})
		stdin.Close()
		<-c.exited
		timer.Stop()
	}()
	return c, nil
}

func (c *Client) stop(err error) {
	c.once.Do(func() {
		c.err = err
		close(c.stopped)
	})
}

// Close interrompe esperas pendentes e aguarda o processo, inclusive após falha.
func (c *Client) Close() error {
	c.stop(io.ErrClosedPipe)
	<-c.exited
	return c.waitErr
}

// Um único escritor evita intercalar registros, mesmo com escritas maiores
// que o buffer do pipe. O chamador pode cancelar enquanto o filho não lê.
func (c *Client) write(stdin io.Writer) {
	encoder := json.NewEncoder(stdin)
	for {
		select {
		case <-c.stopped:
			return
		case cmd := <-c.writes:
			if err := encoder.Encode(cmd); err != nil {
				c.stop(fmt.Errorf("escrita RPC: %w", err))
				return
			}
		}
	}
}

func (c *Client) read(stdout io.Reader) error {
	lines := bufio.NewScanner(stdout)
	lines.Buffer(nil, 64<<20)
	for lines.Scan() {
		var r record
		if err := json.Unmarshal(lines.Bytes(), &r); err != nil {
			return fmt.Errorf("JSONL inválido: %w", err)
		}
		if r.Type == "" {
			return errors.New("registro RPC sem tipo")
		}
		c.mu.Lock()
		target := c.turn
		if r.Type == "response" {
			target = c.pending[r.ID]
		}
		c.mu.Unlock()
		if target == nil {
			continue
		}
		if r.Type != "response" {
			// Scanner reutiliza o buffer no próximo registro.
			r.raw = append(json.RawMessage(nil), lines.Bytes()...)
		}
		select {
		case target.records <- r:
		case <-target.done:
		case <-c.stopped:
			// Drenar a saída durante o encerramento evita bloquear o filho.
			_, err := io.Copy(io.Discard, stdout)
			return err
		}
	}
	if err := lines.Err(); err != nil {
		return fmt.Errorf("leitura RPC: %w", err)
	}
	return fmt.Errorf("RPC encerrado antes da conclusão: %w", io.ErrUnexpectedEOF)
}

var ErrBusy = errors.New("já existe um turno em andamento nesta sessão")

func (c *Client) send(ctx context.Context, cmd command) (*request, func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	req := &request{records: make(chan record), done: make(chan struct{})}
	c.mu.Lock()
	if cmd.Type == "prompt" {
		if c.turn != nil {
			c.mu.Unlock()
			return nil, nil, ErrBusy
		}
		// Um turno rápido pode acabar antes da resposta de aceite.
		c.turn = req
	}
	c.next++
	cmd.ID = strconv.FormatUint(c.next, 10)
	c.pending[cmd.ID] = req
	c.mu.Unlock()
	release := func() {
		c.mu.Lock()
		delete(c.pending, cmd.ID)
		if c.turn == req {
			c.turn = nil
		}
		c.mu.Unlock()
		close(req.done)
	}
	select {
	case c.writes <- cmd:
		return req, release, nil
	case <-ctx.Done():
		release()
		return nil, nil, ctx.Err()
	case <-c.stopped:
		release()
		return nil, nil, c.err
	}
}

func (r record) check(name string) error {
	if r.Command != name {
		return fmt.Errorf("esperado %s, recebido %q", name, r.Command)
	}
	if !r.Success {
		return fmt.Errorf("%s falhou: %s", name, r.Error)
	}
	return nil
}

func (c *Client) call(ctx context.Context, name string) (json.RawMessage, error) {
	return c.invoke(ctx, command{Type: name})
}

func (c *Client) invoke(ctx context.Context, cmd command) (json.RawMessage, error) {
	req, release, err := c.send(ctx, cmd)
	if err != nil {
		return nil, err
	}
	defer release()
	select {
	case reply := <-req.records:
		return reply.Data, reply.check(cmd.Type)
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.stopped:
		return nil, c.err
	}
}

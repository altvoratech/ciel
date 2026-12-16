// Comando experimental do núcleo Go. A CLI interativa continua em coding-agent.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/rpc"
)

const usage = `Uso: ciel [--model provedor/id] [--continue | --resume]
     ciel state [--continue] | --version
     ciel prompt [--continue | --no-session] [--model provedor/id] [--json] [--timeout 5m] "mensagem" ["outra mensagem"...]
  ciel        Abre o terminal interativo. Use /model e Ctrl+S para salvar o modelo padrão.
  state       Consulta o estado em memória ou retoma com --continue.
  prompt      Envia cada argumento como um turno na mesma sessão.
  --json      Emite os eventos JSONL ao vivo em vez do texto final.
  --timeout   Prazo por turno. Ctrl+C cancela a execução.`

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "ciel:", err)
		if errors.Is(err, context.Canceled) {
			os.Exit(130)
		}
		os.Exit(1)
	}
}

func run(args []string) (err error) {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println(usage)
		return nil
	}
	var options rpc.Options
	var messages []string
	var events io.Writer
	timeout := 30 * time.Second
	terminal := len(args) == 0 || strings.HasPrefix(args[0], "-") && args[0] != "--version"
	switch {
	case terminal, slices.Equal(args, []string{"--version"}):
	case slices.Equal(args, []string{"state"}):
		options.NoSession = true
	case slices.Equal(args, []string{"state", "--continue"}):
		options.Continue = true
	case args[0] == "prompt":
		flags := flag.NewFlagSet("prompt", flag.ContinueOnError)
		flags.SetOutput(io.Discard)
		flags.BoolVar(&options.Continue, "continue", false, "")
		flags.BoolVar(&options.NoSession, "no-session", false, "")
		flags.StringVar(&options.Model, "model", "", "")
		flags.DurationVar(&timeout, "timeout", 5*time.Minute, "")
		jsonMode := flags.Bool("json", false, "")
		if err := flags.Parse(args[1:]); errors.Is(err, flag.ErrHelp) {
			fmt.Println(usage)
			return nil
		} else if err != nil {
			return fmt.Errorf("%w\n%s", err, usage)
		}
		messages = flags.Args()
		if len(messages) == 0 || timeout <= 0 || options.NoSession && options.Continue ||
			strings.HasPrefix(options.Model, "-") || strings.HasPrefix(options.Model, "@") {
			return errors.New(usage)
		}
		for _, message := range messages {
			if strings.TrimSpace(message) == "" {
				return errors.New(usage)
			}
		}
		if *jsonMode {
			events = os.Stdout
		}
	default:
		return errors.New(usage)
	}
	runtime, err := config.LoadRuntime()
	if err != nil {
		return err
	}
	if terminal {
		if _, err := os.Stat(runtime.CLIEntry); err != nil {
			return fmt.Errorf("compile a CLI com npm run build: %w", err)
		}
		return launchCLI(runtime.CLIEntry, args)
	}
	if args[0] == "--version" {
		fmt.Println(runtime.Version)
		return nil
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	client, err := rpc.Start(runtime.RPCEntry, options)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := client.Close(); err == nil {
			err = closeErr
		}
	}()
	if args[0] == "state" {
		query, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		state, err := client.State(query)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(state)
	}
	for _, message := range messages {
		turn, cancel := context.WithTimeout(ctx, timeout)
		text, err := client.Prompt(turn, message, events)
		cancel()
		if events == nil && text != "" {
			if _, writeErr := fmt.Println(text); writeErr != nil {
				return writeErr
			}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

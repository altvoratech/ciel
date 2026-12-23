// ciel-readers exposes project-local queries to the session runtime.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/history"
)

type reader struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
	run         func(context.Context, *history.Index, string) error
}

var readers = []reader{
	{
		Name:        "ciel_history",
		Description: "List saved sessions for this project, most recently modified first. Returns metadata only. Default limit: 5.",
		Parameters:  json.RawMessage(`{"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":50}},"additionalProperties":false}`),
		run:         list,
	},
	{
		Name:        "ciel_metrics",
		Description: "Summarize model requests, token usage, cost and tools across all branches of a saved project session. Use a sessionId from ciel_history.",
		Parameters:  json.RawMessage(`{"type":"object","properties":{"sessionId":{"type":"string","minLength":1,"maxLength":256}},"required":["sessionId"],"additionalProperties":false}`),
		run:         metrics,
	},
}

func main() {
	if err := run(context.Background(), os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 1 && args[0] == "--manifest" {
		return json.NewEncoder(os.Stdout).Encode(readers)
	}
	if len(args) != 3 || args[1] == "" {
		return errors.New("expected reader, session directory and arguments")
	}
	for _, r := range readers {
		if r.Name != args[0] {
			continue
		}
		project, err := config.CurrentProject()
		if err != nil {
			return err
		}
		dir, err := project.SessionDir(args[1])
		if err != nil {
			return err
		}
		index, err := history.Open(ctx, project, dir)
		if err != nil {
			return err
		}
		defer index.Close()
		if err := index.Refresh(ctx, false); err != nil {
			return err
		}
		return r.run(ctx, index, args[2])
	}
	return errors.New("unknown reader")
}

func list(ctx context.Context, index *history.Index, raw string) error {
	args := struct {
		Limit int `json:"limit"`
	}{5}
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil || args.Limit < 1 || args.Limit > 50 {
		return errors.New("expected limit between 1 and 50")
	}
	sessions, err := index.List(ctx)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(sessions[:min(len(sessions), args.Limit)])
}

func metrics(ctx context.Context, index *history.Index, raw string) error {
	var args struct {
		ID string `json:"sessionId"`
	}
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil || args.ID == "" || len(args.ID) > 256 {
		return errors.New("expected sessionId")
	}
	tree, err := index.Tree(ctx, args.ID, "")
	if err != nil {
		return err
	}
	report := tree.Metrics()
	report.Events = nil
	return json.NewEncoder(os.Stdout).Encode(report)
}

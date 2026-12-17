package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"strings"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/digest"
	"github.com/altvoratech/ciel/internal/history"
	"github.com/altvoratech/ciel/internal/memory"
)

// Local queries never start Node, load credentials or contact a model.
func local(ctx context.Context, args []string, in io.Reader, out io.Writer) error {
	if args[0] == "digest" && len(args) == 2 {
		switch args[1] {
		case "-":
			return digest.Markdown(ctx, in, out)
		case "--help", "-h":
			_, err := io.WriteString(out, usage+"\n")
			return err
		}
		// Retain the original file/pipe form, which needs no profile or index.
		if path := args[1]; path != "" && !strings.HasPrefix(path, "-") {
			info, err := os.Stat(path)
			if strings.ContainsAny(path, `/\`) || strings.HasSuffix(path, ".md") || err == nil && info.Mode().IsRegular() {
				f, err := os.Open(path)
				if err != nil {
					return err
				}
				defer f.Close()
				return digest.Markdown(ctx, f, out)
			}
		}
	}
	project, err := config.CurrentProject()
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(out)
	if args[0] == "memory" {
		return notes(ctx, project, args[1:], in, encoder)
	}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	dir := flags.String("session-dir", "", "")
	branch := flags.String("branch", "", "")
	var rebuild bool
	var opts digest.Options
	if args[0] == "history" {
		flags.BoolVar(&rebuild, "rebuild", false, "")
	} else if args[0] == "digest" {
		flags.BoolVar(&opts.HTML, "html", false, "")
		flags.BoolVar(&opts.JSON, "json", false, "")
		flags.BoolVar(&opts.Markdown, "markdown", false, "")
		flags.BoolVar(&opts.Excerpts, "excerpts", false, "")
		flags.StringVar(&opts.Dir, "dir", "", "")
	}
	if err := flags.Parse(args[1:]); err != nil || flags.NArg() > 1 || flags.NArg() == 1 && flags.Arg(0) == "" || !opts.Valid() {
		return errors.New(usage)
	}
	source, err := project.SessionDir(*dir)
	if err != nil {
		return err
	}
	index, err := history.Open(ctx, project, source)
	if err != nil {
		return err
	}
	defer index.Close()
	if err := index.Refresh(ctx, rebuild); err != nil {
		return err
	}
	if args[0] == "digest" {
		return digest.Session(ctx, index, flags.Arg(0), *branch, opts, out)
	}
	if args[0] == "history" && flags.NArg() == 0 && *branch == "" {
		list, err := index.List(ctx)
		if err != nil {
			return err
		}
		return encoder.Encode(list)
	}
	tree, err := index.Tree(ctx, flags.Arg(0), *branch)
	if err != nil {
		return err
	}
	if args[0] == "metrics" {
		return encoder.Encode(tree.Metrics())
	}
	return encoder.Encode(tree)
}

func notes(ctx context.Context, project config.Project, args []string, in io.Reader, out *json.Encoder) error {
	if !(len(args) == 1 && args[0] == "list" ||
		len(args) == 2 && (args[0] == "set" || args[0] == "get" || args[0] == "delete")) {
		return errors.New(usage)
	}
	store, err := memory.Open(ctx, project)
	if err != nil {
		return err
	}
	defer store.Close()
	switch args[0] {
	case "list":
		keys, err := store.Keys(ctx)
		if err != nil {
			return err
		}
		return out.Encode(keys)
	case "get":
		value, err := store.Get(ctx, args[1])
		if err != nil {
			return err
		}
		return out.Encode(value)
	case "set":
		value, err := io.ReadAll(io.LimitReader(in, memory.MaxBytes+1))
		if err != nil {
			return err
		}
		return store.Set(ctx, args[1], string(value))
	default:
		return store.Delete(ctx, args[1])
	}
}

func withNote(ctx context.Context, key, message, resumedFile string) (string, error) {
	project, err := config.CurrentProject()
	if err != nil {
		return "", err
	}
	// The runtime's default directory encodes both a/b and a-b as a-b.
	// Check the actual header before putting a private note in a resumed conversation.
	if resumedFile != "" {
		f, err := os.Open(resumedFile)
		if err == nil {
			defer f.Close()
			var header struct{ Type, CWD string }
			if json.NewDecoder(io.LimitReader(f, 1<<20)).Decode(&header) != nil ||
				header.Type != "session" || !project.Matches(header.CWD) {
				return "", errors.New("não foi possível confirmar o projeto da conversa para --memory")
			}
		} else if !os.IsNotExist(err) {
			return "", err
		}
	}
	store, err := memory.Open(ctx, project)
	if err != nil {
		return "", err
	}
	defer store.Close()
	value, err := store.Get(ctx, key)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(map[string]string{key: value})
	if err != nil {
		return "", err
	}
	return "Nota do projeto (contexto): " + string(data) + "\n\n" + message, nil
}

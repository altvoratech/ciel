package main

import (
	"context"
	"errors"
	"flag"
	"io"
	"os"
	"path/filepath"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/mapreport"
	"github.com/altvoratech/ciel/internal/projectmap"
)

func mapQuery(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	flags := flag.NewFlagSet("map", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	q := projectmap.Query{Action: args[0]}
	flags.StringVar(&q.Path, "path", "", "")
	flags.StringVar(&q.To, "to", "", "")
	flags.StringVar(&q.Query, "query", "", "")
	flags.BoolVar(&q.All, "all", false, "")
	flags.IntVar(&q.Limit, "limit", 30, "")
	flags.IntVar(&q.Offset, "offset", 0, "")
	if err := flags.Parse(args[1:]); err != nil || flags.NArg() != 0 {
		return errors.New(usage)
	}
	p, err := config.CurrentProject()
	if err != nil {
		return err
	}
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	idx, err := projectmap.Open(ctx, p, func(ctx context.Context) ([]string, uint64, error) {
		names, err := projectmap.ListOnce(ctx, filepath.Dir(bin), p.CWD)
		return names, 0, err
	})
	if err != nil {
		return err
	}
	defer idx.Close()
	raw, err := mapreport.Run(ctx, idx, q)
	if err != nil {
		return err
	}
	_, err = out.Write(append(raw, '\n'))
	return err
}

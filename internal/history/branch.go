package history

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
)

// Walk reads just the selected JSONL entries without storing message text in SQLite.
// The bytes passed to visit are valid only until it returns.
func (i *Index) Walk(ctx context.Context, tree Tree, visit func(Entry, []byte) error) error {
	return i.walk(ctx, tree, nil, visit)
}

// Source copies the header line and the raw line of every entry in the tree snapshot.
func (i *Index) Source(ctx context.Context, tree Tree) (json.RawMessage, []json.RawMessage, error) {
	var header json.RawMessage
	var entries []json.RawMessage
	err := i.walk(ctx, tree,
		func(raw []byte) error { header = bytes.Clone(raw); return nil },
		func(_ Entry, raw []byte) error { entries = append(entries, bytes.Clone(raw)); return nil })
	if err != nil {
		return nil, nil, err
	}
	return header, entries, nil
}

func (i *Index) walk(ctx context.Context, tree Tree, header func([]byte) error, visit func(Entry, []byte) error) error {
	files, err := os.ReadDir(i.dir)
	if err != nil {
		return err
	}
	changed := errors.New("a sessão mudou durante a leitura; repita o comando")
	var file *os.File
	for _, entry := range files {
		key := sha256.Sum256([]byte(entry.Name()))
		if !bytes.Equal(tree.source, key[:]) || !entry.Type().IsRegular() {
			continue
		}
		file, err = os.Open(filepath.Join(i.dir, entry.Name()))
		if err != nil {
			return err
		}
		defer file.Close()
		break
	}
	if file == nil {
		return changed
	}
	unchanged := func() bool {
		info, err := file.Stat()
		return err == nil && info.Mode().IsRegular() && info.Size() == tree.rev.bytes && info.ModTime().UnixNano() == tree.rev.modified
	}
	if !unchanged() {
		return changed
	}
	reader := bufio.NewReaderSize(io.LimitReader(file, tree.rev.bytes), 64<<10)
	nodes := tree.Nodes
	for seq := 0; len(nodes) > 0; {
		if err := ctx.Err(); err != nil {
			return err
		}
		raw, err := readLine(reader)
		if err != nil && err != io.EOF {
			return err
		}
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 {
			if err == io.EOF {
				return changed
			}
			continue
		}
		if seq == 0 || seq == nodes[0].Seq {
			var meta struct {
				ID, Type, CWD string
				ParentID      *string
			}
			if json.Unmarshal(raw, &meta) != nil {
				return changed
			}
			if seq == 0 {
				if meta.Type != "session" || meta.ID != tree.ID || !i.project.Matches(meta.CWD) {
					return changed
				}
				if header != nil {
					if err := header(raw); err != nil {
						return err
					}
				}
			} else {
				node := nodes[0]
				if meta.ID != node.ID || meta.Type != node.Kind || !sameParent(meta.ParentID, node.Parent) {
					return changed
				}
				if err := visit(node, raw); err != nil {
					return err
				}
				nodes = nodes[1:]
			}
		}
		seq++
	}
	if !unchanged() {
		return changed
	}
	return ctx.Err()
}

func sameParent(a, b *string) bool {
	return a == b || a != nil && b != nil && *a == *b
}

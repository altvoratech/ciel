package history

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/metrics"
	"github.com/altvoratech/ciel/internal/storage"
)

const schema = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, source BLOB UNIQUE NOT NULL, bytes INTEGER NOT NULL, modified INTEGER NOT NULL,
  started TEXT NOT NULL, leaf TEXT NOT NULL, entries INTEGER NOT NULL, partial INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS entries (
  session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, id TEXT NOT NULL, parent TEXT, kind TEXT NOT NULL, stamp TEXT NOT NULL,
  kept TEXT NOT NULL, origin TEXT NOT NULL, target TEXT NOT NULL, tokens INTEGER NOT NULL, events BLOB,
  PRIMARY KEY(session,seq), UNIQUE(session,id)
) WITHOUT ROWID;`

type Index struct {
	db      *sql.DB
	project config.Project
	dir     string
}

type Session struct {
	ID        string `json:"sessionId"`
	Timestamp string `json:"timestamp"`
	Leaf      string `json:"leafId,omitempty"`
	Entries   int    `json:"entries"`
	Partial   bool   `json:"partial"`
}

type Entry struct {
	Seq       int     `json:"seq"`
	ID        string  `json:"id"`
	Parent    *string `json:"parentId"`
	Kind      string  `json:"type"`
	Timestamp string  `json:"timestamp"`
	Kept      string  `json:"firstKeptEntryId,omitempty"`
	From      string  `json:"fromId,omitempty"`
	Target    string  `json:"targetId,omitempty"`
	Tokens    int64   `json:"tokensBefore,omitempty"`
}

type Tree struct {
	Session
	Nodes  []Entry `json:"nodes"`
	events []metrics.Event
	source []byte
	rev    revision
}

func Open(ctx context.Context, p config.Project, dir string) (*Index, error) {
	name := fmt.Sprintf("history-%x.sqlite", sha256.Sum256([]byte(dir)))
	db, err := storage.Open(ctx, filepath.Join(p.DataDir(), name), schema)
	if err != nil {
		return nil, err
	}
	return &Index{db, p, dir}, nil
}

func (i *Index) Close() error { return i.db.Close() }

type revision struct{ bytes, modified int64 }

// Refresh atomically replaces changed sessions. A failed rebuild leaves the previous snapshot intact.
func (i *Index) Refresh(ctx context.Context, rebuild bool) error {
	tx, err := i.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Reproject pre-task event blobs once, atomically with the refresh.
	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version == 0 {
		rebuild = true
		if _, err := tx.ExecContext(ctx, "PRAGMA user_version = 1"); err != nil {
			return err
		}
	}
	files, err := os.ReadDir(i.dir)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	current := make(map[[32]byte]revision)
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".jsonl") || !f.Type().IsRegular() {
			continue
		}
		info, err := f.Info()
		if err != nil {
			return err
		}
		current[sha256.Sum256([]byte(f.Name()))] = revision{info.Size(), info.ModTime().UnixNano()}
	}
	// Remove all stale rows before inserting, so a file rename cannot duplicate a session ID.
	rows, err := tx.QueryContext(ctx, `SELECT source,bytes,modified FROM sessions`)
	if err != nil {
		return err
	}
	var stale [][]byte
	for rows.Next() {
		var key []byte
		var old revision
		if err := rows.Scan(&key, &old.bytes, &old.modified); err != nil {
			rows.Close()
			return err
		}
		if len(key) != sha256.Size {
			rows.Close()
			return errors.New("índice inválido: reconstrua o histórico")
		}
		k := [32]byte(key)
		if now, exists := current[k]; exists && !rebuild && now == old {
			delete(current, k)
		} else {
			stale = append(stale, key)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, key := range stale {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE source=?`, key); err != nil {
			return err
		}
	}
	for _, f := range files {
		key := sha256.Sum256([]byte(f.Name()))
		if rev, ok := current[key]; ok {
			if err := i.load(ctx, tx, f.Name(), key[:], rev); err != nil {
				return fmt.Errorf("sessão %x: %w", key[:6], err)
			}
		}
	}
	return tx.Commit()
}

func (i *Index) List(ctx context.Context) ([]Session, error) {
	rows, err := i.db.QueryContext(ctx, `SELECT id,started,leaf,entries,partial FROM sessions ORDER BY modified DESC,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Session{}
	for rows.Next() {
		var s Session
		if err := rows.Scan(&s.ID, &s.Timestamp, &s.Leaf, &s.Entries, &s.Partial); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// Tree returns all branches in append order, or the ancestry of a specific entry.
func (i *Index) Tree(ctx context.Context, id, leaf string) (Tree, error) {
	return i.tree(ctx, id, leaf, false)
}

// Branch defaults to the ancestry of the last saved entry, never to all branches.
func (i *Index) Branch(ctx context.Context, id, leaf string) (Tree, error) {
	return i.tree(ctx, id, leaf, true)
}

func (i *Index) tree(ctx context.Context, id, leaf string, branch bool) (Tree, error) {
	tx, err := i.db.BeginTx(ctx, nil)
	if err != nil {
		return Tree{}, err
	}
	defer tx.Rollback()
	tree := Tree{Nodes: []Entry{}, events: []metrics.Event{}}
	err = tx.QueryRowContext(ctx, `SELECT id,started,leaf,entries,partial,source,bytes,modified FROM sessions
		WHERE ?='' OR id=? ORDER BY modified DESC,id LIMIT 1`, id, id).
		Scan(&tree.ID, &tree.Timestamp, &tree.Leaf, &tree.Entries, &tree.Partial, &tree.source, &tree.rev.bytes, &tree.rev.modified)
	if errors.Is(err, sql.ErrNoRows) {
		return Tree{}, errors.New("sessão não encontrada neste projeto")
	}
	if err != nil {
		return Tree{}, err
	}
	if branch && leaf == "" {
		leaf = tree.Leaf
		if leaf == "" {
			return Tree{}, errors.New("sessão sem entradas")
		}
	}
	query := `SELECT seq,id,parent,kind,stamp,kept,origin,target,tokens,events FROM entries WHERE session=?`
	args := []any{tree.ID}
	if leaf != "" {
		query = `WITH RECURSIVE branch(id) AS (
			VALUES(?) UNION SELECT parent FROM entries JOIN branch ON entries.id=branch.id WHERE session=?
		) ` + query + ` AND id IN branch`
		args = []any{leaf, tree.ID, tree.ID}
	}
	rows, err := tx.QueryContext(ctx, query+` ORDER BY seq`, args...)
	if err != nil {
		return Tree{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var e Entry
		var data []byte
		if err := rows.Scan(&e.Seq, &e.ID, &e.Parent, &e.Kind, &e.Timestamp, &e.Kept, &e.From, &e.Target, &e.Tokens, &data); err != nil {
			return Tree{}, err
		}
		tree.Nodes = append(tree.Nodes, e)
		if len(data) > 0 {
			var events []metrics.Event
			if err := json.Unmarshal(data, &events); err != nil {
				return Tree{}, errors.New("métricas inválidas: reconstrua o histórico")
			}
			tree.events = append(tree.events, events...)
		}
	}
	if err := rows.Err(); err != nil {
		return Tree{}, err
	}
	if leaf != "" {
		if len(tree.Nodes) == 0 {
			return Tree{}, errors.New("entrada não encontrada no histórico")
		}
		tree.Leaf, tree.Entries = leaf, len(tree.Nodes)
	}
	return tree, nil
}

func (t Tree) Metrics() metrics.Report {
	report := metrics.Summarize(t.ID, t.Partial, t.events)
	for _, event := range t.events {
		if !strings.HasPrefix(event.Kind, "task.") {
			continue
		}
		stamps := make(map[int]int64)
		want := t.Leaf
		var end int64
		for i := len(t.Nodes) - 1; i >= 0; i-- {
			node := t.Nodes[i]
			if node.ID != want {
				continue
			}
			stamp, _ := time.Parse(time.RFC3339Nano, node.Timestamp)
			stamps[node.Seq] = stamp.UnixMilli()
			if node.ID == t.Leaf {
				end = stamps[node.Seq]
			}
			if node.Parent == nil {
				break
			}
			want = *node.Parent
		}
		report.Tasks = metrics.TaskStatsFor(t.events, stamps, end)
		break
	}
	return report
}

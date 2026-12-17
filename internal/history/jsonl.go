package history

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/altvoratech/ciel/internal/metrics"
)

var identifier = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$`)

type record struct {
	metrics.Input
	ID, CWD, FirstKeptEntryID, FromID, TargetID string
	Version                                     int
	ParentID                                    json.RawMessage
	Timestamp                                   time.Time
	TokensBefore                                int64
}

// Read a fixed-size snapshot so an append can be picked up on the next refresh.
func (i *Index) load(ctx context.Context, tx *sql.Tx, name string, key []byte, rev revision) error {
	f, err := os.Open(filepath.Join(i.dir, name))
	if err != nil {
		return err
	}
	defer f.Close()
	source := &io.LimitedReader{R: f, N: rev.bytes}
	reader := bufio.NewReaderSize(source, 64<<10)
	session := Session{}
	states := make(map[string]metrics.State)
	insert, err := tx.PrepareContext(ctx, `INSERT INTO entries VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer insert.Close()
	for line := 1; ; line++ {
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
				break
			}
			continue
		}
		var r record
		if decodeErr := json.Unmarshal(raw, &r); decodeErr != nil {
			// Do not log parser messages: they may include fragments of private fields.
			if err == io.EOF && errors.Is(json.NewDecoder(bytes.NewReader(raw)).Decode(&json.RawMessage{}), io.ErrUnexpectedEOF) {
				session.Partial = true
				break
			}
			return fmt.Errorf("JSONL inválido na linha %d", line)
		}
		if session.ID == "" {
			if r.Type != "session" || r.CWD == "" {
				return errors.New("cabeçalho JSONL inválido")
			}
			if !i.project.Matches(r.CWD) {
				return nil
			}
			if r.Version != 2 && r.Version != 3 {
				return errors.New("versão de sessão incompatível: esperada v2 ou v3")
			}
			if !identifier.MatchString(r.ID) || r.Timestamp.IsZero() {
				return errors.New("identidade ou data de sessão inválida")
			}
			session.ID = r.ID
			_, err = tx.ExecContext(ctx, `INSERT INTO sessions VALUES (?,?,?,?,?,'',0,0)`,
				r.ID, key, rev.bytes, rev.modified, r.Timestamp.UTC().Format(time.RFC3339Nano))
			if err != nil {
				return err
			}
			continue
		}
		if err := appendRecord(ctx, insert, &session, states, &r); err != nil {
			return fmt.Errorf("linha %d: %w", line, err)
		}
	}
	if source.N != 0 {
		return errors.New("arquivo truncado durante a leitura")
	}
	if session.ID == "" {
		return nil // A new file may not have its header yet.
	}
	_, err = tx.ExecContext(ctx, `UPDATE sessions SET leaf=?,entries=?,partial=? WHERE id=?`,
		session.Leaf, session.Entries, session.Partial, session.ID)
	return err
}

func readLine(reader *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		part, err := reader.ReadSlice('\n')
		if len(line)+len(part) > 64<<20 {
			return nil, errors.New("linha JSONL maior que 64 MiB")
		}
		if err != bufio.ErrBufferFull && line == nil {
			return part, err
		}
		line = append(line, part...)
		if err != bufio.ErrBufferFull {
			return line, err
		}
	}
}

func appendRecord(ctx context.Context, insert *sql.Stmt, session *Session, states map[string]metrics.State, r *record) error {
	if _, duplicate := states[r.ID]; duplicate || !identifier.MatchString(r.ID) || r.Timestamp.IsZero() {
		return errors.New("entrada inválida ou duplicada")
	}
	var parent *string
	if json.Unmarshal(r.ParentID, &parent) != nil {
		return errors.New("parentId inválido")
	}
	var state metrics.State
	if parent != nil {
		var found bool
		state, found = states[*parent]
		if !found {
			return errors.New("parentId não encontrado")
		}
	}
	e := Entry{ID: r.ID, Parent: parent, Seq: session.Entries + 1, Kind: r.Type, Timestamp: r.Timestamp.UTC().Format(time.RFC3339Nano)}
	switch r.Type {
	case "compaction":
		if _, exists := states[r.FirstKeptEntryID]; !exists && r.FirstKeptEntryID != r.ID {
			return errors.New("firstKeptEntryId não encontrado")
		}
		e.Kept, e.Tokens = r.FirstKeptEntryID, r.TokensBefore
	case "branch_summary":
		if !identifier.MatchString(r.FromID) {
			return errors.New("fromId inválido")
		}
		e.From = r.FromID
	case "label", "context_edit":
		if !identifier.MatchString(r.TargetID) {
			return errors.New("targetId inválido")
		}
		e.Target = r.TargetID
	case "message", "model_change", "thinking_level_change", "usage", "custom", "custom_message", "session_info":
	default:
		return errors.New("tipo de entrada inválido")
	}
	next, events := state.Project(session.ID, e.Seq, &r.Input)
	var data []byte
	if len(events) != 0 {
		var err error
		data, err = json.Marshal(events)
		if err != nil {
			return err
		}
	}
	_, err := insert.ExecContext(ctx, session.ID, e.Seq, e.ID, e.Parent, e.Kind, e.Timestamp, e.Kept, e.From, e.Target, e.Tokens, data)
	if err != nil {
		return err
	}
	states[e.ID] = next
	session.Entries, session.Leaf = e.Seq, e.ID
	return nil
}

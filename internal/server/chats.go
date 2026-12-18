package server

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/history"
	"github.com/altvoratech/ciel/internal/rpc"
	"github.com/altvoratech/ciel/internal/session"
	"github.com/altvoratech/ciel/internal/storage"
)

// Web IDs are separate from session IDs: terminal IDs can be user-chosen,
// and two projects can each contain a session with the same name.
const schema = `
CREATE TABLE IF NOT EXISTS chats(
 id TEXT PRIMARY KEY, cwd TEXT NOT NULL, session TEXT NOT NULL,
 created TEXT NOT NULL, updated TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'build',
 saved INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', UNIQUE(cwd,session)
);`

func uuid() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&15 | 64
	b[8] = b[8]&63 | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

type hub struct {
	ctx     context.Context
	project config.Project
	entry   string
	db      *sql.DB
	mu      sync.Mutex
	chats   map[string]*chat
}

type chat struct {
	id, cwd, sid, mode string
	// op serializes startup, changes to the session and turn admission.
	op                         sync.Mutex
	client                     *rpc.Client
	saved, resumed, lost, busy bool
	revision                   os.FileInfo
	file                       string
	idle                       *time.Timer
	// Subscribers and decisions must remain available during a turn.
	mu        sync.Mutex
	cancel    context.CancelCauseFunc
	pending   *approval
	seq, turn int
	events    []event
	observers map[chan event]bool
}

func (h *hub) open(ctx context.Context) error {
	db, err := storage.Open(ctx, filepath.Join(h.project.Profile, "web.sqlite"), schema)
	if err != nil {
		return err
	}
	h.db = db
	h.chats = make(map[string]*chat)
	return nil
}

func (h *hub) close() {
	var wg sync.WaitGroup
	for _, c := range h.chats {
		wg.Go(func() {
			c.op.Lock()
			defer c.op.Unlock()
			c.stop()
		})
	}
	wg.Wait()
	h.db.Close()
}

func (c *chat) stop() {
	if c.idle != nil {
		c.idle.Stop()
	}
	if c.client != nil {
		c.client.Close()
		c.client = nil
		c.revision = nil
	}
}

func (c *chat) release() {
	if !c.busy && c.client != nil {
		if c.idle != nil {
			c.idle.Stop()
		}
		c.idle = time.AfterFunc(5*time.Minute, func() {
			c.op.Lock()
			defer c.op.Unlock()
			if !c.busy {
				c.stop()
			}
		})
	}
	c.op.Unlock()
}

func (h *hub) lookup(ctx context.Context, id string) (*chat, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c := h.chats[id]; c != nil {
		return c, nil
	}
	c := &chat{id: id, observers: make(map[chan event]bool)}
	err := h.db.QueryRowContext(ctx, `SELECT cwd,session,mode,saved FROM chats WHERE id=?`, id).Scan(&c.cwd, &c.sid, &c.mode, &c.saved)
	if err != nil {
		return nil, err
	}
	h.chats[id] = c
	return c, nil
}

type summary struct {
	ID      string `json:"chatId"`
	CWD     string `json:"cwd"`
	Mode    string `json:"mode"`
	Title   string `json:"title"`
	Created string `json:"createdAt"`
	Updated string `json:"updatedAt"`
}

// Discover the launch project's terminal sessions without booting a model runtime.
func (h *hub) list(ctx context.Context) ([]summary, error) {
	dir, err := h.project.SessionDir("")
	if err != nil {
		return nil, err
	}
	index, err := history.Open(ctx, h.project, dir)
	if err != nil {
		return nil, err
	}
	defer index.Close()
	if err = index.Refresh(ctx, false); err != nil {
		return nil, err
	}
	sessions, err := index.List(ctx)
	if err != nil {
		return nil, err
	}
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, s := range sessions {
		if s.Partial {
			continue
		}
		if _, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO chats(id,cwd,session,created,updated,saved) VALUES(?,?,?,?,?,1)`, uuid(), h.project.CWD, s.ID, s.Timestamp, s.Timestamp); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	rows, err := h.db.QueryContext(ctx, `SELECT id,cwd,mode,title,created,updated FROM chats ORDER BY updated DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []summary{}
	for rows.Next() {
		var s summary
		if err := rows.Scan(&s.ID, &s.CWD, &s.Mode, &s.Title, &s.Created, &s.Updated); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (h *hub) connect(ctx context.Context, c *chat) (session.State, error) {
	var state session.State
	// A terminal may have advanced the same file between web turns.
	if c.client != nil && !c.busy {
		current, _ := os.Stat(c.file)
		if (current == nil) != (c.revision == nil) || current != nil && (!os.SameFile(current, c.revision) || current.Size() != c.revision.Size() || !current.ModTime().Equal(c.revision.ModTime())) {
			c.stop()
		}
	}
	if c.client == nil {
		p := config.Project{CWD: c.cwd, Profile: h.project.Profile}
		dir, err := p.SessionDir("")
		if err != nil {
			return state, err
		}
		c.client, err = rpc.StartWeb(h.entry, c.cwd, p.Profile, dir, c.sid)
		if err != nil {
			return state, err
		}
	}
	state, err := c.client.State(ctx)
	if err != nil || state.ID != c.sid {
		if !c.busy {
			c.stop()
		}
		return state, errors.New("sessão indisponível")
	}
	if c.file != state.File || c.revision == nil && !c.busy {
		c.file = state.File
		c.revision, _ = os.Stat(c.file)
		c.resumed = c.revision != nil
		c.lost = c.saved && !c.resumed
	}
	return state, nil
}

func (h *hub) save(c *chat, title string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	info, err := c.client.WebState(ctx)
	if err != nil {
		c.stop()
		return err
	}
	c.mode = info.Mode
	c.revision, _ = os.Stat(c.file)
	c.saved = c.revision != nil
	if c.saved {
		c.lost = false
	}
	_, err = h.db.ExecContext(ctx, `UPDATE chats SET mode=?,saved=?,updated=?,title=CASE WHEN title='' THEN ? ELSE title END WHERE id=?`,
		info.Mode, c.saved, time.Now().UTC().Format(time.RFC3339Nano), short(title, 80), c.id)
	return err
}

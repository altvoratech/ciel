// Package memory stores only explicit local notes. Rebuilding history never touches this database.
package memory

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/storage"
)

const MaxBytes = 16 << 10

var keyPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)

type Store struct{ db *sql.DB }

func Open(ctx context.Context, p config.Project) (*Store, error) {
	db, err := storage.Open(ctx, filepath.Join(p.DataDir(), "memory.sqlite"),
		`CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`)
	if err != nil {
		return nil, err
	}
	return &Store{db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) Set(ctx context.Context, key, value string) error {
	if !keyPattern.MatchString(key) {
		return errors.New("chave inválida: use até 64 letras ASCII, números, pontos, traços ou sublinhados, começando com letra ou número")
	}
	if len(value) > MaxBytes || strings.TrimSpace(value) == "" || !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return errors.New("a nota deve conter texto UTF-8 de até 16 KiB")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO notes VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

func (s *Store) Get(ctx context.Context, key string) (string, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM notes WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("nota não encontrada neste projeto")
	}
	return value, err
}

func (s *Store) Delete(ctx context.Context, key string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM notes WHERE key=?`, key)
	return err
}

func (s *Store) Keys(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT key FROM notes ORDER BY key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := []string{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

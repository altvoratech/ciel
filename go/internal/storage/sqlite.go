// Package storage opens private SQLite files without requiring a system SQLite installation.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	sqlite "modernc.org/sqlite"
)

// Open serializes refreshes before they inspect the source files, including across processes.
func Open(ctx context.Context, path, schema string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err == nil {
		if err := file.Close(); err != nil {
			return nil, err
		}
	} else if !os.IsExist(err) {
		return nil, err
	} else if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("esperado arquivo SQLite regular")
	}
	name := filepath.ToSlash(path)
	if !strings.HasPrefix(name, "/") {
		name = "/" + name // Windows drive
	}
	uri := url.URL{Scheme: "file", Path: name, RawQuery: "_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=secure_delete(1)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := incremental(ctx, db); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.ExecContext(ctx, schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// incremental lets Compact return freed pages to the file system. A new file takes the mode before its
// first table; a file created without it converts once through VACUUM. A busy conversion waits for the
// next open instead of failing this one.
func incremental(ctx context.Context, db *sql.DB) error {
	var mode int
	if err := db.QueryRowContext(ctx, "PRAGMA auto_vacuum").Scan(&mode); err != nil {
		return err
	}
	if mode == 2 {
		return nil
	}
	if _, err := db.ExecContext(ctx, "PRAGMA auto_vacuum=INCREMENTAL"); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, "VACUUM"); err != nil {
		if ctx.Err() == nil && isSQLiteBusyOrLocked(err) {
			return nil
		}
		return err
	}
	return nil
}

func isSQLiteBusyOrLocked(err error) bool {
	var sqlErr *sqlite.Error
	if !errors.As(err, &sqlErr) {
		return false
	}
	code := sqlErr.Code() & 0xff
	return code == 5 || code == 6
}

// Compact releases free pages once they exceed a quarter of the file. Call it outside a transaction,
// after writes that replace or delete rows.
func Compact(ctx context.Context, db *sql.DB) error {
	var pages, free int
	if err := db.QueryRowContext(ctx, "PRAGMA page_count").Scan(&pages); err != nil {
		return err
	}
	if err := db.QueryRowContext(ctx, "PRAGMA freelist_count").Scan(&free); err != nil {
		return err
	}
	if free*4 <= pages {
		return nil
	}
	_, err := db.ExecContext(ctx, "PRAGMA incremental_vacuum")
	return err
}

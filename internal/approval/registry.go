package approval

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"path/filepath"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/storage"
)

// The transcript only carries references. In particular it cannot supply a
// directory, resurrect a revoked grant, or move a grant to a different file.
const schema = `CREATE TABLE IF NOT EXISTS directory_grants (
 id TEXT PRIMARY KEY, session TEXT NOT NULL, file TEXT NOT NULL,
 parent TEXT NOT NULL, directory TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0
); CREATE INDEX IF NOT EXISTS by_session ON directory_grants(session,file);`

func (b Branch) open(ctx context.Context) (*sql.DB, error) {
	if b.Session == "" || !filepath.IsAbs(b.Profile) || !filepath.IsAbs(b.Project) || !filepath.IsAbs(b.File) {
		return nil, errors.New("invalid branch")
	}
	p := config.Project{CWD: b.Project, Profile: b.Profile}
	return storage.Open(ctx, filepath.Join(p.DataDir(), "approvals.sqlite"), schema)
}

func (b Branch) create(ctx context.Context, parent, directory string) (Grant, error) {
	db, err := b.open(ctx)
	if err != nil {
		return Grant{}, err
	}
	defer db.Close()
	var key [16]byte
	rand.Read(key[:])
	grant := Grant{ID: hex.EncodeToString(key[:]), Directory: directory}
	_, err = db.ExecContext(ctx, `INSERT INTO directory_grants(id,session,file,parent,directory) VALUES(?,?,?,?,?)`, grant.ID, b.Session, b.File, parent, directory)
	return grant, err
}

// Ancestry, lookup and mutation are one transaction. A revocation deletes the
// private record, so even an older copy of the branch cannot restore it.
func (b Branch) active(ctx context.Context, directory, revoke string) ([]Grant, error) {
	if len(b.Refs) == 0 {
		return nil, nil
	}
	db, err := b.open(ctx)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var grants []Grant
	for _, ref := range b.Refs {
		g := Grant{ID: ref.ID}
		err = tx.QueryRowContext(ctx, `SELECT directory,uses FROM directory_grants WHERE id=? AND session=? AND file=? AND parent=?`, ref.ID, b.Session, b.File, ref.Parent).Scan(&g.Directory, &g.Uses)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		switch {
		case directory != "":
			if !g.covers(directory) {
				continue
			}
			_, err = tx.ExecContext(ctx, `UPDATE directory_grants SET uses=uses+1 WHERE id=?`, g.ID)
			g.Uses++
		case revoke != "":
			if revoke != "todas" && revoke != g.ID {
				continue
			}
			_, err = tx.ExecContext(ctx, `DELETE FROM directory_grants WHERE id=?`, g.ID)
		}
		if err != nil {
			return nil, err
		}
		grants = append(grants, g)
		if directory != "" {
			break
		}
	}
	return grants, tx.Commit()
}

package projectmap

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/storage"
)

const parseLimit = 4 << 20

const schema = `
CREATE TABLE IF NOT EXISTS facts_v1(path TEXT PRIMARY KEY, digest TEXT NOT NULL, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY, stamp TEXT DEFAULT CURRENT_TIMESTAMP, digest TEXT NOT NULL, changes BLOB NOT NULL);`

// Inventory returns relative file names and a watch generation. Zero disables
// the metadata shortcut (lost events, polling or unavailable watcher).
type Inventory func(context.Context) ([]string, uint64, error)

func (i *Index) Directory() string { return i.root.Name() }

type Index struct {
	db      *sql.DB
	root    *os.Root
	profile string
	list    Inventory
	mu      sync.Mutex
	// Only shared inside this connection. The immediate transaction serializes
	// readers before listing, including workers in other sessions.
	last       *project
	stamp      string
	generation uint64
	infos      map[string]os.FileInfo
}

func Open(ctx context.Context, p config.Project, list Inventory) (*Index, error) {
	root, err := os.OpenRoot(p.CWD)
	if err != nil {
		return nil, err
	}
	db, err := storage.Open(ctx, filepath.Join(p.DataDir(), "map.sqlite"), schema)
	if err != nil {
		root.Close()
		return nil, err
	}
	if err := boundVisits(ctx, db); err != nil {
		db.Close()
		root.Close()
		return nil, err
	}
	profile, err := filepath.EvalSymlinks(p.Profile)
	if err != nil {
		db.Close()
		root.Close()
		return nil, err
	}
	rel, err := filepath.Rel(p.CWD, profile)
	if err != nil || !filepath.IsLocal(rel) {
		rel = ""
	}
	return &Index{root: root, db: db, list: list, profile: filepath.ToSlash(rel)}, nil
}

func (i *Index) Close() {
	i.root.Close()
	i.db.Close()
}

type change struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

// visitPaths bounds one scan's stored paths; a checkout reorganization would otherwise keep thousands.
const visitPaths = 200

// visit is the stored form of one scan's changes. Scans before it stored a bare JSON array of changes.
type visit struct {
	Added     int      `json:"added"`
	Modified  int      `json:"modified"`
	Deleted   int      `json:"deleted"`
	Paths     []change `json:"paths"`
	Truncated bool     `json:"truncated,omitempty"`
}

func summarize(changes []change) visit {
	v := visit{Paths: changes}
	for _, c := range changes {
		switch c.Kind {
		case "added":
			v.Added++
		case "modified":
			v.Modified++
		default:
			v.Deleted++
		}
	}
	if len(changes) > visitPaths {
		v.Paths, v.Truncated = changes[:visitPaths], true
	}
	if v.Paths == nil {
		v.Paths = []change{}
	}
	return v
}

// boundVisits rewrites scans stored before visit as bounded summaries, then releases the space.
func boundVisits(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, "SELECT id, changes FROM visits WHERE substr(CAST(changes AS TEXT), 1, 1) = '['")
	if err != nil {
		return err
	}
	legacy := map[int][]byte{}
	for rows.Next() {
		var id int
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return err
		}
		legacy[id] = raw
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(legacy) == 0 {
		return err
	}
	for id, raw := range legacy {
		v, err := readVisit(raw)
		if err != nil {
			return err
		}
		bounded, err := json.Marshal(v)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE visits SET changes = ? WHERE id = ?", bounded, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return storage.Compact(ctx, db)
}

// readVisit accepts both stored formats (see visit).
func readVisit(raw []byte) (visit, error) {
	if trimmed := bytes.TrimSpace(raw); bytes.HasPrefix(trimmed, []byte("[")) || bytes.Equal(trimmed, []byte("null")) {
		var changes []change
		if err := json.Unmarshal(raw, &changes); err != nil {
			return visit{}, err
		}
		return summarize(changes), nil
	}
	var v visit
	err := json.Unmarshal(raw, &v)
	return v, err
}

// Names returns the filtered inventory for checks that do not need parsing or a SQLite transaction.
func (i *Index) Names(ctx context.Context) ([]string, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	names, _, err := i.list(ctx)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(names, func(name string) bool { return !i.Allowed(name) }), nil
}

// Allowed also applies to removed paths returned by Git.
func (i *Index) Allowed(name string) bool {
	return allowed(name, i.profile)
}

func allowed(name, profile string) bool {
	if !fs.ValidPath(name) || name == "." || strings.Contains(name, `\`) || strings.HasPrefix(name, "sessions/") || profile == "." || strings.HasPrefix(name, profile+"/") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".env") || slices.Contains(Excluded, part) {
			return false
		}
	}
	return true
}

// Assets stay listed but are never read: they have no imports and would only inflate the totals.
var (
	assetExts = []string{".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".avif", ".woff", ".woff2", ".ttf", ".otf", ".eot",
		".zip", ".gz", ".tgz", ".tar", ".xz", ".zst", ".7z", ".node", ".wasm", ".so", ".dylib", ".dll", ".exe", ".pdf",
		".sqlite", ".db", ".mp3", ".mp4", ".wav", ".mov", ".webm"}
	lockfiles = []string{"package-lock.json", "go.sum", "Cargo.lock", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "uv.lock", "poetry.lock"}
	dataExts  = []string{".json", ".jsonl", ".ndjson", ".sse", ".csv", ".tsv"}
)

// dataLimit separates ordinary configuration from large recorded data.
const dataLimit = 256 << 10

func asset(name string, size int64) bool {
	ext := strings.ToLower(path.Ext(name))
	// The Code Mode lab loads lab/catalog/*.json as MCP tool lists, regardless of size.
	if ext == ".json" && strings.HasSuffix("/"+path.Dir(name), "/lab/catalog") {
		return true
	}
	return slices.Contains(assetExts, ext) || slices.Contains(lockfiles, path.Base(name)) ||
		(slices.Contains(dataExts, ext) && size > dataLimit)
}

// Excluded applies to both the Rust walk and its recursive watcher.
var Excluded = []string{".git", ".ciel", ".pi", ".agents", ".claude", "node_modules", "dist", "build", "out", ".turbo", ".next", ".astro", ".wrangler", ".venv", "__pycache__", "target", "coverage"}

func (i *Index) read(name string, info os.FileInfo) ([]byte, string, error) {
	if asset(name, info.Size()) {
		return nil, fmt.Sprintf("asset:%d:%d", info.Size(), info.ModTime().UnixNano()), nil
	}
	if info.Size() > parseLimit {
		return nil, fmt.Sprintf("large:%d:%d", info.Size(), info.ModTime().UnixNano()), nil
	}
	f, err := i.root.Open(filepath.FromSlash(name))
	if err != nil {
		return nil, "", err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, "", errors.New("file replaced during scan")
	}
	b := make([]byte, info.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, "", err
	}
	if after, err := f.Stat(); err != nil || after.Size() != info.Size() || after.ModTime() != info.ModTime() {
		return nil, "", errors.New("file changed during scan")
	}
	return b, fmt.Sprintf("%x", sha256.Sum256(b)), nil
}

func parse(name string, digest string, b []byte, pool *parsers) (facts, error) {
	data := facts{Path: name}
	switch path.Ext(name) {
	case ".rs":
		data.RustParser = rustParser
	case ".md", ".mdx":
		data.DocParser = docParser
	}
	if strings.HasPrefix(digest, "asset:") {
		return data, nil
	}
	if b == nil {
		data.Signals = []string{"above 4 MiB"}
		return data, nil
	}
	if bytes.IndexByte(b, 0) >= 0 || !utf8.Valid(b) {
		data.Signals = []string{"binary"}
		return data, nil
	}
	data.Lines = bytes.Count(b, []byte{'\n'})
	if len(b) > 0 && b[len(b)-1] != '\n' {
		data.Lines++
	}
	if *pool == nil {
		p, err := newParsers()
		if err != nil {
			return data, err
		}
		*pool = p
	}
	pool.analyze(&data, b)
	return data, nil
}

// outdated reports facts that an older parser saved for the same content.
func outdated(name string, f facts) bool {
	switch path.Ext(name) {
	case ".rs":
		return f.RustParser != rustParser
	case ".md", ".mdx":
		return f.DocParser != docParser
	}
	return false
}

func loadCache(ctx context.Context, tx *sql.Tx) (map[string]string, map[string][]byte, error) {
	rows, err := tx.QueryContext(ctx, "SELECT path,digest,data FROM facts_v1")
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	digests := map[string]string{}
	cache := map[string][]byte{}
	for rows.Next() {
		var name, digest string
		var data []byte
		if err := rows.Scan(&name, &digest, &data); err != nil {
			return nil, nil, err
		}
		digests[name] = digest
		cache[name] = data
	}
	return digests, cache, rows.Err()
}

type source struct {
	name, digest string
	data         facts
	config       []byte
	changed      bool
	err          error
}

// Each worker owns its Tree-sitter parsers. Only the transaction owner writes
// to SQLite. Bound both the number of trees and the queue of source buffers.
func (i *Index) sources(ctx context.Context, infos map[string]os.FileInfo, digests map[string]string, cache map[string][]byte, reuse bool) (<-chan source, func()) {
	ctx, cancel := context.WithCancel(ctx)
	jobs := make(chan string)
	results := make(chan source)
	var workers sync.WaitGroup
	workers.Go(func() {
		defer close(jobs)
		for name := range infos {
			select {
			case jobs <- name:
			case <-ctx.Done():
				return
			}
		}
	})
	for range min(4, runtime.GOMAXPROCS(0), len(infos)) {
		workers.Go(func() {
			var pool parsers
			defer func() { pool.close() }()
			for name := range jobs {
				s := source{name: name, digest: digests[name]}
				base := path.Base(name)
				config := base == "package.json" || base == "tsconfig.json" || base == "go.mod"
				old := i.infos[name]
				if !reuse || config || old == nil || !unchanged(old, infos[name]) || json.Unmarshal(cache[name], &s.data) != nil {
					var b []byte
					b, s.digest, s.err = i.read(name, infos[name])
					if config {
						s.config = b
					}
					// Reparse entries of an older parser without changing the content history.
					if s.err == nil && (s.digest != digests[name] || json.Unmarshal(cache[name], &s.data) != nil || outdated(name, s.data)) {
						s.changed = true
						s.data, s.err = parse(name, s.digest, b, &pool)
					}
				}
				select {
				case results <- s:
				case <-ctx.Done():
					return
				}
			}
		})
	}
	go func() { workers.Wait(); close(results) }()
	return results, func() { cancel(); workers.Wait() }
}

func (i *Index) refresh(ctx context.Context, tx *sql.Tx) (*project, error) {
	names, generation, err := i.list(ctx)
	if err != nil {
		return nil, err
	}
	infos := make(map[string]os.FileInfo, len(names))
	same := generation != 0 && generation == i.generation && i.last != nil
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !i.Allowed(name) {
			continue
		}
		info, err := i.root.Lstat(filepath.FromSlash(name))
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		infos[name] = info
		old := i.infos[name]
		same = same && old != nil && unchanged(old, info)
	}
	var previous string
	if err := tx.QueryRowContext(ctx, "SELECT digest FROM visits ORDER BY id DESC LIMIT 1").Scan(&previous); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if same && len(infos) == len(i.infos) && previous == i.stamp {
		return i.last, nil
	}
	digests, cache, err := loadCache(ctx, tx)
	if err != nil {
		return nil, err
	}
	files := map[string]*file{}
	inputs := map[string]facts{}
	configs := map[string][]byte{}
	changes := []change{}
	next := make(map[string]string, len(infos))
	results, finish := i.sources(ctx, infos, digests, cache, generation != 0 && previous == i.stamp)
	defer finish()
	for s := range results {
		if s.err != nil {
			return nil, s.err
		}
		name := s.name
		next[name] = s.digest
		files[name] = &file{Path: name, digest: s.digest, Role: role(name, infos[name].Size()), Bytes: infos[name].Size()}
		if s.config != nil {
			configs[name] = s.config
		}
		if s.changed {
			raw, err := json.Marshal(s.data)
			if err != nil {
				return nil, err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO facts_v1 VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest, data=excluded.data", name, s.digest, raw); err != nil {
				return nil, err
			}
			kind := "modified"
			if digests[name] == "" {
				kind = "added"
			}
			// A file that became or stopped being an asset changed its digest format, not its content.
			migrated := digests[name] != "" && strings.HasPrefix(s.digest, "asset:") != strings.HasPrefix(digests[name], "asset:")
			if s.digest != digests[name] && !migrated {
				changes = append(changes, change{name, kind})
			}
		}
		inputs[name] = s.data
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	hash := sha256.New()
	for _, name := range slices.Sorted(maps.Keys(next)) {
		fmt.Fprintf(hash, "%s\x00%s\n", name, next[name])
	}
	for name := range digests {
		if infos[name] != nil {
			continue
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM facts_v1 WHERE path=?", name); err != nil {
			return nil, err
		}
		changes = append(changes, change{name, "deleted"})
	}
	result, err := analyze(files, inputs, configs)
	if err != nil {
		return nil, err
	}
	stamp := fmt.Sprintf("%x", hash.Sum(nil))
	if previous != stamp {
		if previous == "" {
			changes = nil
		} else {
			slices.SortFunc(changes, func(a, b change) int { return strings.Compare(a.Path, b.Path) })
		}
		raw, err := json.Marshal(summarize(changes))
		if err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO visits(digest,changes) VALUES(?,?)", stamp, raw); err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM visits WHERE id <= (SELECT max(id)-10 FROM visits)"); err != nil {
			return nil, err
		}
	}
	i.last, i.stamp, i.generation, i.infos = result, stamp, generation, infos
	return result, nil
}

package mapreport

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"errors"
	"fmt"
	"hash"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// Read object names only. Git status/diff can run repository-defined clean filters.
func git(ctx context.Context, dir string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"}, args...)...)
	cmd.Dir = dir
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_OPTIONAL_LOCKS=0", "GIT_NO_LAZY_FETCH=1", "GIT_NO_REPLACE_OBJECTS=1")
	return cmd.Output()
}

func objects(data []byte, allowed func(string) bool) (map[string]string, error) {
	files := map[string]string{}
	for record := range bytes.SplitSeq(data, []byte{0}) {
		if len(record) == 0 {
			continue
		}
		meta, name, ok := strings.Cut(string(record), "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 3 {
			return nil, errors.New("invalid Git inventory")
		}
		if !allowed(name) || !strings.HasPrefix(fields[0], "100") {
			continue
		}
		switch fields[2] {
		case "0":
			files[name] = fields[1]
		case "1", "2", "3":
			return nil, errors.New("unmerged Git index")
		default:
			files[name] = fields[2]
		}
	}
	return files, nil
}

func staged(ctx context.Context, dir string, allowed func(string) bool) (map[string]string, error) {
	prefix, err := git(ctx, dir, "rev-parse", "--show-prefix")
	if err != nil || len(bytes.TrimSuffix(prefix, []byte{'\n'})) != 0 {
		return nil, errors.New("run this query at the Git root")
	}
	raw, err := git(ctx, dir, "ls-files", "--stage", "-z")
	if err != nil {
		return nil, err
	}
	return objects(raw, allowed)
}

func changes(ctx context.Context, dir string, names []string, index map[string]string, allowed func(string) bool, emit func(change)) error {
	format, err := git(ctx, dir, "rev-parse", "--show-object-format")
	if err != nil {
		return err
	}
	var h hash.Hash = sha1.New() // Git object identity, not a security decision.
	if string(format) == "sha256\n" {
		h = sha256.New()
	}
	head := map[string]string{}
	_, err = git(ctx, dir, "rev-parse", "--verify", "--quiet", "HEAD")
	var exit *exec.ExitError
	if err == nil {
		raw, err := git(ctx, dir, "ls-tree", "-rz", "HEAD")
		if err != nil {
			return err
		}
		head, err = objects(raw, allowed)
		if err != nil {
			return err
		}
	} else if !errors.As(err, &exit) || exit.ExitCode() != 1 {
		return err
	}
	compare("staged", head, index, emit)
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	disk := map[string]string{}
	// Include tracked files even when a new ignore rule hides them from the walk.
	for _, name := range names {
		disk[name] = ""
	}
	for name := range index {
		disk[name] = ""
	}
	buf := make([]byte, 64<<10)
	for name := range disk {
		if err := ctx.Err(); err != nil {
			return err
		}
		info, err := root.Lstat(name)
		if errors.Is(err, os.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
			delete(disk, name)
			continue
		}
		if err != nil {
			return err
		}
		f, err := root.Open(filepath.FromSlash(name))
		if err != nil {
			return err
		}
		actual, err := f.Stat()
		if err != nil || !os.SameFile(info, actual) {
			f.Close()
			return errors.New("file replaced during comparison")
		}
		h.Reset()
		fmt.Fprintf(h, "blob %d%c", info.Size(), 0)
		n, err := io.CopyBuffer(h, io.LimitReader(f, info.Size()+1), buf)
		after, statErr := f.Stat()
		f.Close()
		if err != nil {
			return err
		}
		if statErr != nil || n != info.Size() || after.ModTime() != info.ModTime() {
			return errors.New("file changed during comparison")
		}
		disk[name] = fmt.Sprintf("%x", h.Sum(nil))
	}
	compare("workspace", index, disk, emit)
	return nil
}

type change struct {
	Source string `json:"source"`
	Kind   string `json:"kind"`
	Path   string `json:"path"`
	From   string `json:"from,omitempty"`
}

func compare(source string, before, after map[string]string, emit func(change)) {
	removed, added := map[string][]string{}, map[string][]string{}
	for name, id := range before {
		if after[name] == "" {
			removed[id] = append(removed[id], name)
		}
	}
	for name, id := range after {
		if before[name] == "" {
			added[id] = append(added[id], name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(after)) {
		id := after[name]
		if before[name] == id {
			continue
		}
		c := change{Source: source, Path: name, Kind: "modified"}
		if before[name] == "" {
			c.Kind = "added"
			if len(removed[id]) == 1 && len(added[id]) == 1 {
				c.Kind = "moved"
				c.From = removed[id][0]
				delete(removed, id)
			}
		}
		emit(c)
	}
	for _, name := range slices.Sorted(maps.Keys(before)) {
		if after[name] == "" && len(removed[before[name]]) > 0 {
			emit(change{Source: source, Path: name, Kind: "deleted"})
		}
	}
}

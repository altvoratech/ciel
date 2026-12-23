package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/altvoratech/ciel/internal/config"
)

var errTarget = errors.New("unverified target")

// Resolve parents and dangling links even when the final file does not exist.
// Cleaning ".." before following a link can inspect a different shell target.
func canonical(cwd, path string) (string, error) {
	if path == "" || cwd == "" || strings.ContainsRune(path, 0) {
		return "", errTarget
	}
	if !filepath.IsAbs(path) {
		path = cwd + string(filepath.Separator) + path
	}
	return resolve(path, 0)
}

func resolve(path string, links int) (string, error) {
	if links > 40 {
		return "", errTarget
	}
	volume := filepath.VolumeName(path)
	dir := volume + string(filepath.Separator)
	parts := strings.Split(filepath.ToSlash(path[len(volume):]), "/")
	for n, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			dir = filepath.Dir(dir)
			continue
		}
		next := filepath.Join(dir, part)
		info, err := os.Lstat(next)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		if info != nil && info.Mode()&fs.ModeSymlink != 0 {
			dest, err := os.Readlink(next)
			if err != nil {
				return "", err
			}
			if !filepath.IsAbs(dest) {
				dest = dir + "/" + dest
			}
			return resolve(dest+"/"+strings.Join(parts[n+1:], "/"), links+1)
		}
		dir = next
	}
	return dir, nil
}

// An environment file has `env` as a whole dot-separated word after a dot: .env, .env.local,
// prod.env, app.env.local. Templates and source code that loads variables are not secrets.
// Keep in sync with isProtectedPath in packages/coding-agent/src/core/git/git-runner.ts.
var (
	envFile     = regexp.MustCompile(`^(?:[^/]*\.)env(?:\.[^/]*)?$|^\.envrc$`)
	envTemplate = regexp.MustCompile(`\.(?:example|sample|template)$`)
	envCode     = regexp.MustCompile(`\.(?:[cm]?[jt]sx?|go|py|rs|rb|java|kt|php|cs|swift|sh)$`)
)

// protectedPath reports whether any component of path names Git metadata,
// dependencies or an environment file.
func protectedPath(path string) bool {
	for part := range strings.SplitSeq(filepath.ToSlash(path), "/") {
		part = strings.ToLower(part)
		if part == ".git" || part == "node_modules" ||
			envFile.MatchString(part) && !envTemplate.MatchString(part) && !envCode.MatchString(part) {
			return true
		}
	}
	return false
}

// Both the given and the resolved path count: a link may hide a protected name.
func (i *inspection) protected(name, path string) bool {
	if !i.ProtectedPaths || !protectedPath(name) && !protectedPath(path) {
		return false
	}
	i.add(Deny, "protected-paths", "Protected path: write, edit and removal are not allowed.", path, path)
	return true
}

func inside(path, root string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && filepath.IsLocal(rel)
}

// Walk markers first: ordinary writes and reads need no Git subprocess.
func gitRoot(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	if info == nil || !info.IsDir() {
		path = filepath.Dir(path)
	}
	for {
		if _, err := os.Lstat(filepath.Join(path, ".git")); err == nil {
			return path, nil
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(path)
		if parent == path {
			return "", nil
		}
		path = parent
	}
}

func (i *inspection) git(root string, args ...string) ([]byte, error) {
	// Inspection must not start a repository's configured file monitor.
	cmd := exec.CommandContext(i.ctx, "git", append([]string{"-c", "core.fsmonitor=false"}, args...)...)
	cmd.Dir = root
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_OPTIONAL_LOCKS=0")
	return cmd.Output()
}

// hooksDir returns the hook directory Git uses for the repository.
func (i *inspection) hooksDir(root string) (string, error) {
	path, err := i.git(root, "rev-parse", "--git-path", "hooks")
	if err != nil {
		return "", err
	}
	hooks := strings.TrimSuffix(string(path), "\n")
	if !filepath.IsAbs(hooks) {
		hooks = filepath.Join(root, hooks)
	}
	return hooks, nil
}

// projectHooks reports whether a core.hooksPath value names the project's own
// hooks: the configured directory or Husky's. Git resolves a relative value
// from the top of the working tree. Any other value can turn the hooks off.
func (i *inspection) projectHooks(cwd, value string) (bool, error) {
	root, err := gitRoot(cwd)
	if err != nil || root == "" || value == "" {
		return false, err
	}
	dir, err := canonical(root, value)
	if err != nil {
		return false, nil
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return false, nil
	}
	configured, err := i.hooksDir(root)
	if err != nil {
		return false, err
	}
	for _, own := range []string{configured, filepath.Join(root, ".husky"), filepath.Join(root, ".husky", "_")} {
		if path, err := canonical(root, own); err == nil && path == dir {
			return true, nil
		}
	}
	return false, nil
}

func (i *inspection) gates(cwd string) (bool, error) {
	root, err := gitRoot(cwd)
	if err != nil || root == "" {
		return false, err
	}
	hooks, err := i.hooksDir(root)
	if err != nil {
		return false, err
	}
	for _, path := range []string{"pre-commit", "commit-msg", "pre-push", "pre-merge-commit", ".husky",
		"lint-staged.config.mjs", "lint-staged.config.js", ".lintstagedrc", ".lintstagedrc.json"} {
		dir := hooks
		if strings.HasPrefix(path, ".") || strings.HasPrefix(path, "lint-") {
			dir = root
		}
		if _, err := os.Stat(filepath.Join(dir, path)); err == nil {
			return true, nil
		} else if !errors.Is(err, fs.ErrNotExist) {
			return false, err
		}
	}
	return false, nil
}

func (i *inspection) target(path string, deleting bool) (root string, outside bool, err error) {
	if i.project == "" {
		i.Cwd, err = canonical(i.Cwd, i.Cwd)
		if err != nil {
			return
		}
		// A delegated cwd changes relative paths, never the parent's project boundary.
		base := i.Cwd
		if i.ProjectCwd != "" {
			base, err = canonical(i.Cwd, i.ProjectCwd)
			if err != nil {
				return
			}
		}
		i.project, err = gitRoot(base)
		if err != nil {
			return
		}
		if i.project == "" {
			i.project = base
		}
		i.Root, err = canonical(i.Cwd, i.Root)
		if err != nil {
			return
		}
		// A temporary --agent-dir must not turn the user's default profile into scratch space.
		home, e := config.DefaultProfile()
		if e != nil {
			return "", false, e
		}
		active := i.Profile
		i.Profile, err = canonical(i.Cwd, active)
		if err != nil {
			return
		}
		i.homeProfile = i.Profile
		if home != active {
			i.homeProfile, err = canonical(i.Cwd, home)
			if err != nil {
				return
			}
		}
	}
	affects := func(dir string) bool {
		return inside(path, dir) || deleting && inside(dir, path)
	}
	if affects(i.Profile) || i.homeProfile != i.Profile && affects(i.homeProfile) || i.project != i.Root && affects(i.Root) {
		i.add(Deny, "autodefesa", "Ciel profile and source files are protected.", path, path)
		return
	}
	root, err = gitRoot(path)
	outside = !inside(path, i.project) && !(root == "" && inside(path, os.TempDir()))
	if outside {
		i.add(Ask, "fora-do-projeto", "Target outside the project.", path, path)
	}
	return
}

func (i *inspection) write(cwd, name string) error {
	path, err := canonical(cwd, name)
	if err != nil || path == os.DevNull || i.protected(name, path) {
		return err
	}
	root, _, err := i.target(path, false)
	if err != nil || root == "" {
		return err
	}
	data, err := os.ReadFile(filepath.Join(root, "package.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var pkg struct{ Scripts map[string]string }
	if err := json.Unmarshal(data, &pkg); err != nil {
		return err
	}
	for script, source := range pkg.Scripts {
		if !strings.Contains(source, ">") {
			continue
		}
		err := walkShell(source, root, func(cmd command) error {
			for _, dest := range cmd.redirects {
				if dest == "" || cmd.cwd == "" {
					continue
				}
				file, err := canonical(cmd.cwd, dest)
				if err != nil {
					return err
				}
				if file == path {
					i.add(Review, "arquivo-gerado", "Generated file. Run the generator instead.", path+" → npm run "+script, path)
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (i *inspection) remove(cwd, name string, forced bool) error {
	if name == "" || cwd == "" {
		i.unknown("exclusao-alvo-dinamico")
		return nil
	}
	// Unlinking a symlink removes its directory entry, not its referent.
	dir, base := filepath.Split(name)
	parent, err := canonical(cwd, dir+".")
	if err != nil {
		return err
	}
	path := filepath.Join(parent, base)
	if i.protected(name, path) {
		return nil
	}
	root, outside, err := i.target(path, true)
	if err != nil {
		return err
	}
	if root != "" {
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		files, err := i.git(root, "--literal-pathspecs", "ls-files", "-z", "--", rel)
		if err != nil {
			return err
		}
		if len(files) > 0 {
			first, _, _ := bytes.Cut(files, []byte{0})
			detail := path + " → " + string(first)
			i.add(Ask, "exclusao-versionada", "Deletion of tracked files.", detail, path)
			return nil
		}
		if forced && rel != "." {
			_, err = i.git(root, "check-ignore", "-q", "--", rel)
			if err == nil {
				return nil
			}
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 {
				return err
			}
		}
	}
	if forced && !outside {
		i.add(Ask, "exclusao-nao-versionada", "Recursive forced deletion of untracked files.", path, path)
	}
	return nil
}

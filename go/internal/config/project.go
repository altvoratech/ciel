package config

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Project follows the runtime's cwd scope, even for subdirectories of one repository.
type Project struct {
	CWD     string
	Profile string
}

func CurrentProject() (Project, error) {
	cwd, err := os.Getwd()
	if err != nil {
		return Project{}, err
	}
	cwd, err = filepath.EvalSymlinks(cwd)
	if err != nil {
		return Project{}, err
	}
	var profile string
	if override := os.Getenv("CIEL_CODING_AGENT_DIR"); override != "" {
		profile, err = absolute(override)
	} else {
		profile, err = DefaultProfile()
	}
	return Project{CWD: cwd, Profile: profile}, err
}

// DefaultProfile locates the user's profile even when this process uses a different one.
func DefaultProfile() (string, error) {
	return absolute("~/.ciel/agent")
}

func absolute(path string) (string, error) {
	if path == "~" || strings.HasPrefix(filepath.ToSlash(path), "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		path = filepath.Join(home, path[1:])
	}
	return filepath.Abs(path)
}

func projectKey(path string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(path)
	}
	return path
}

func (p Project) Matches(cwd string) bool {
	return filepath.IsAbs(cwd) && projectKey(filepath.Clean(cwd)) == projectKey(p.CWD)
}

// DataDir avoids collisions in the runtime's lossy session directory encoding.
func (p Project) DataDir() string {
	return filepath.Join(p.Profile, "projects", fmt.Sprintf("%x", sha256.Sum256([]byte(projectKey(p.CWD)))))
}

func (p Project) SessionDir(override string) (string, error) {
	if override == "" {
		override = os.Getenv("CIEL_CODING_AGENT_SESSION_DIR")
	}
	if override == "" {
		var settings struct{ SessionDir string }
		data, err := os.ReadFile(filepath.Join(p.Profile, "settings.json"))
		if err == nil {
			if err := json.Unmarshal(data, &settings); err != nil {
				return "", fmt.Errorf("settings.json inválido: %w", err)
			}
			override = settings.SessionDir
		} else if !os.IsNotExist(err) {
			return "", err
		}
	}
	if override != "" {
		return absolute(override)
	}
	path := strings.TrimPrefix(strings.TrimPrefix(p.CWD, "/"), `\`)
	safe := strings.NewReplacer("/", "-", `\`, "-", ":", "-").Replace(path)
	return filepath.Join(p.Profile, "sessions", "--"+safe+"--"), nil
}

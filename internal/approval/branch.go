package approval

import (
	"path/filepath"

	"github.com/altvoratech/ciel/internal/policy"
)

const grantAnswer = "grant"

// References come from the active ancestry, not from the whole transcript.
// The directory itself is only trusted when read from the private registry.
type Reference struct {
	ID     string `json:"id"`
	Parent string `json:"parent"`
}

type Branch struct {
	Session string      `json:"session"`
	File    string      `json:"file"`
	Project string      `json:"project"`
	Profile string      `json:"profile"`
	Refs    []Reference `json:"refs"`
}

type Grant struct {
	ID        string `json:"id"`
	Directory string `json:"directory"`
	Uses      int    `json:"uses"`
}

// Only match a directory returned by policy.WriteDirectory after all denials
// and previous refusals have been checked. Never compare path prefixes.
func (g Grant) covers(directory string) bool {
	if directory == "" || !filepath.IsAbs(g.Directory) {
		return false
	}
	rel, err := filepath.Rel(g.Directory, directory)
	return err == nil && filepath.IsLocal(rel)
}

func (b Branch) validFor(call policy.Call) bool {
	project := call.ProjectCwd
	if project == "" {
		project = call.Cwd
	}
	return b.Session != "" && filepath.IsAbs(b.File) && b.Project == project && b.Profile == call.Profile
}

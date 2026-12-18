package policy

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
)

// Call contains only metadata needed for inspection, never file contents.
type Call struct {
	Mode           string   `json:"mode"`
	Builtin        bool     `json:"builtin"`
	Cwd            string   `json:"cwd"`
	ProjectCwd     string   `json:"projectCwd,omitempty"`
	Root           string   `json:"root"`
	Profile        string   `json:"profile"`
	Tool           string   `json:"tool"`
	Command        string   `json:"command"`
	Path           string   `json:"path"`
	Argv           []string `json:"argv"`
	Destructive    bool     `json:"destructive"`
	PermissionGate bool     `json:"permissionGate"`
	ProtectedPaths bool     `json:"protectedPaths"`
}

type Outcome string

const (
	Allow  Outcome = "allow"
	Ask    Outcome = "ask"
	Review Outcome = "review"
	Deny   Outcome = "deny"
)

type Finding struct {
	ID         string  `json:"id"`
	Rule       string  `json:"rule"`
	Outcome    Outcome `json:"outcome"`
	Reason     string  `json:"reason"`
	ReasonCode string  `json:"reasonCode"`
	Detail     string  `json:"detail"`
}

type inspection struct {
	ctx context.Context
	Call
	project     string
	homeProfile string
	found       []Finding
	gitPublish  bool
}

// Evaluate returns all applicable rules, strongest first. No findings means allow.
func Evaluate(ctx context.Context, call Call) []Finding {
	i := &inspection{ctx: ctx, Call: call}
	if !filepath.IsAbs(call.Cwd) || !filepath.IsAbs(call.Profile) || !filepath.IsAbs(call.Root) || call.Tool == "" {
		i.unknown("inspecao-inconclusiva")
		return i.found
	}
	if err := i.inspect(); err != nil || ctx.Err() != nil {
		i.unknown("inspecao-inconclusiva")
	}
	priority := map[Outcome]int{Deny: 3, Review: 2, Ask: 1}
	slices.SortStableFunc(i.found, func(a, b Finding) int { return priority[b.Outcome] - priority[a.Outcome] })
	return i.found
}

func (i *inspection) inspect() error {
	tool := i.Tool
	switch i.Mode {
	case "build":
		// Apply the regular policy below.
	case "ask", "plan":
		if !i.Builtin || i.Destructive || !slices.Contains([]string{"read", "ls", "find", "grep", "ciel_map", "ciel_consulta", "ciel_skill_search", "ask_question", "tasklist", "todo", "ciel_history", "ciel_metrics"}, tool) {
			reason := "Read-only mode blocks this tool. Leave implementation to Build."
			if tool == "bash" || tool == "powershell" {
				reason += " Do not retry the shell. Use declared readers for inspection; try a supplied path directly before searching."
			}
			i.add(Deny, "modo", reason, tool, i.Mode, tool)
		}
		return nil
	default:
		i.add(Deny, "modo-invalido", "Missing or invalid Ciel mode. Check the session runtime.", "", i.Mode)
		return nil
	}
	if strings.HasPrefix(tool, "mcp__") {
		tool = strings.ReplaceAll(strings.ToLower(tool[strings.LastIndex(tool, "__")+2:]), "-", "_")
		if i.Command != "" {
			if err := i.shell(i.Command, i.Cwd, 0); err != nil {
				return err
			}
		}
		switch tool {
		case "write", "edit", "write_file", "edit_file", "create_file", "append_file":
			if err := i.write(i.Cwd, i.Path); err != nil {
				return err
			}
		case "delete", "delete_file", "remove_file", "delete_directory":
			if err := i.remove(i.Cwd, i.Path, true); err != nil {
				return err
			}
		case "move_file", "bash", "shell", "execute_command", "run_command":
			// A remote server may use its own path or command schema.
		default:
			verb, _, _ := strings.Cut(tool, "_")
			if !i.Destructive && i.Command == "" && !slices.Contains([]string{"delete", "remove", "write", "edit", "update", "create"}, verb) {
				return nil
			}
		}
		i.add(Ask, "mcp", "External operation requires approval.", i.Tool, i.Tool, i.Path, i.Command)
		return nil
	}
	switch tool {
	case "write", "edit":
		if i.ProtectedPaths {
			target, err := canonical(i.Cwd, i.Path)
			if err != nil {
				return err
			}
			for _, path := range []string{i.Path, target} {
				for _, part := range strings.Split(filepath.ToSlash(path), "/") {
					if part == ".git" || part == "node_modules" || strings.Contains(part, ".env") {
						i.add(Deny, "protected-paths", "Protected path: write and edit are not allowed.", path, target)
						return nil
					}
				}
			}
		}
		return i.write(i.Cwd, i.Path)
	case "bash":
		return i.shell(i.Command, i.Cwd, 0)
	case "powershell":
		i.add(Ask, "powershell", "PowerShell requires interactive review.", tool, i.Command)
	case "secure_sudo":
		if !filepath.IsAbs(i.Path) || i.Argv == nil {
			i.unknown("sudo-executavel-indireto")
			return nil
		}
		exe, err := filepath.EvalSymlinks(i.Path)
		if err != nil {
			return err
		}
		head := filepath.Base(exe)
		if slices.Contains([]string{"sh", "bash", "dash", "zsh", "ksh", "env", "sudo", "su", "doas", "pkexec", "xargs", "busybox", "nice", "nohup", "timeout", "setsid"}, head) {
			i.unknown("sudo-executavel-indireto")
			return nil
		}
		i.add(Ask, "sudo", "Run as root using local authentication.", exe, append([]string{exe}, i.Argv...)...)
		c := command{cwd: i.Cwd, head: head, args: i.Argv}
		if head == "git" {
			return i.gitCommand(c)
		}
		return i.files(c)
	default:
		if i.Destructive {
			i.add(Ask, "destrutivo", "Destructive operation.", tool, tool)
		}
	}
	return nil
}

func (i *inspection) unknown(rule string) {
	reason := map[string]string{
		"alvo-indireto":            "Cannot inspect targets supplied through xargs. Pass each path explicitly.",
		"comando-dinamico":         "Cannot resolve the executable. Use a literal command name.",
		"git-alvo-indireto":        "Cannot resolve the Git working tree or subcommand. Use an explicit repository and literal subcommand.",
		"escrita-alvo-dinamico":    "Cannot resolve the output path. Use a literal destination without wildcards.",
		"sudo-executavel-indireto": "Use a direct executable with explicit arguments instead of a shell or wrapper.",
	}[rule]
	if reason == "" {
		reason = "The target could not be verified. Specify explicit paths."
	}
	i.add(Deny, rule, reason, "", rule)
}

func (i *inspection) add(outcome Outcome, rule, reason, detail string, resource ...string) {
	i.addReason(outcome, rule, rule, reason, detail, resource...)
}

func (i *inspection) addReason(outcome Outcome, rule, reasonCode, reason, detail string, resource ...string) {
	// The action key excludes provider call IDs: a retry must match a refusal.
	key, _ := json.Marshal(append([]string{i.Cwd, rule}, resource...))
	id := fmt.Sprintf("%.10x", sha256.Sum256(key))
	for _, f := range i.found {
		if f.ID == id {
			return
		}
	}
	i.found = append(i.found, Finding{ID: id, Rule: rule, Outcome: outcome, Reason: reason, ReasonCode: reasonCode, Detail: detail})
}

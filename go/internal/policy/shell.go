package policy

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

type command struct {
	cwd       string
	head      string
	args      []string
	redirects []string
	skipHooks bool
	indirect  bool
	stdinArgs bool
	line      uint
}

// Empty means unresolved. Never execute substitutions or read shell variables.
func word(parts []syntax.WordPart, quoted bool) string {
	var text strings.Builder
	for _, part := range parts {
		switch p := part.(type) {
		case *syntax.Lit:
			if strings.Contains(p.Value, `\`) || !quoted && strings.ContainsAny(p.Value, "{}") {
				return ""
			}
			text.WriteString(p.Value)
		case *syntax.SglQuoted:
			if p.Dollar {
				return ""
			}
			text.WriteString(p.Value)
		case *syntax.DblQuoted:
			value := word(p.Parts, true)
			if value == "" || p.Dollar {
				return ""
			}
			text.WriteString(value)
		default:
			return ""
		}
	}
	value := text.String()
	if !quoted && strings.HasPrefix(value, "~") {
		home, err := os.UserHomeDir()
		if err != nil || value != "~" && !strings.HasPrefix(value, "~/") {
			return ""
		}
		value = home + value[1:]
	}
	return value
}

func (c *command) assignment(value string) {
	name, _, _ := strings.Cut(value, "=")
	switch name {
	case "HUSKY", "HUSKY_SKIP_HOOKS":
		c.skipHooks = value == "HUSKY=0" || value == "HUSKY_SKIP_HOOKS=1" || c.skipHooks
	case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE":
		c.indirect = true
	}
}

func (c *command) parse(call *syntax.CallExpr) {
	for _, a := range call.Assigns {
		if a.Value != nil {
			c.assignment(a.Name.Value + "=" + word(a.Value.Parts, false))
		}
	}
	for _, arg := range call.Args {
		c.args = append(c.args, word(arg.Parts, false))
	}
	for len(c.args) > 0 {
		// A literal [ ... ] invokes test. Keep inspecting its redirections and nested commands.
		bracketTest := c.args[0] == "[" && c.args[len(c.args)-1] == "]"
		if c.args[0] == "" || !bracketTest && strings.ContainsAny(c.args[0], "*?[") {
			c.head = "?"
			return
		}
		c.head, c.args = filepath.Base(c.args[0]), c.args[1:]
		switch c.head {
		case "env", "nice", "ionice", "nohup", "exec", "command", "builtin", "xargs", "time":
			c.stdinArgs = c.stdinArgs || c.head == "xargs"
			for len(c.args) > 0 {
				opt := c.args[0]
				if !strings.HasPrefix(opt, "-") && !(c.head == "env" && strings.Contains(opt, "=")) {
					break
				}
				c.assignment(opt)
				c.args = c.args[1:]
				takesValue := c.head == "env" && opt == "-u" || c.head == "nice" && opt == "-n" ||
					c.head == "ionice" && (opt == "-c" || opt == "-n") ||
					c.head == "xargs" && slices.Contains([]string{"-n", "-I", "-P", "-a"}, opt)
				if takesValue && len(c.args) > 0 {
					c.args = c.args[1:]
				}
				if opt == "-C" || opt == "-S" || strings.HasPrefix(opt, "--chdir") || strings.HasPrefix(opt, "--split-string") {
					c.head = "?"
					return
				}
			}
		default:
			return
		}
	}
}

// Walk the Bash syntax tree, including commands nested inside arguments and
// here-documents. A subshell's cd must not change its parent's working directory.
func walkShell(source, cwd string, visit func(command) error) error {
	file, err := syntax.NewParser().Parse(strings.NewReader(source), "")
	if err != nil || strings.ContainsRune(source, 0) {
		return errTarget
	}
	var scopes []string
	syntax.Walk(file, func(node syntax.Node) bool {
		if node == nil {
			if prev := scopes[len(scopes)-1]; prev != "" {
				cwd = prev
			}
			scopes = scopes[:len(scopes)-1]
			return true
		}
		if err != nil {
			return false
		}
		save := ""
		switch n := node.(type) {
		case *syntax.Subshell, *syntax.CmdSubst, *syntax.ProcSubst, *syntax.FuncDecl:
			save = cwd
		case *syntax.BinaryCmd:
			if n.Op == syntax.Pipe || n.Op == syntax.PipeAll {
				save = cwd
			}
		case *syntax.Stmt:
			if n.Background {
				save = cwd
			}
			c := command{cwd: cwd, line: n.Pos().Line()}
			if call, ok := n.Cmd.(*syntax.CallExpr); ok {
				c.parse(call)
			}
			for _, r := range n.Redirs {
				switch r.Op {
				case syntax.DplOut, syntax.RdrOut, syntax.AppOut, syntax.RdrInOut, syntax.RdrClob, syntax.RdrAll, syntax.AppAll:
					dest := word(r.Word.Parts, false)
					if _, numErr := strconv.Atoi(dest); r.Op == syntax.DplOut && (numErr == nil || dest == "-") {
						continue
					}
					c.redirects = append(c.redirects, dest)
				}
			}
			err = visit(c)
			switch c.head {
			case "cd", "pushd", "popd":
				cwd = ""
				if paths := positional(c.args); len(paths) == 1 && paths[0] != "-" {
					cwd, _ = canonical(c.cwd, paths[0])
					if info, statErr := os.Stat(cwd); statErr != nil || !info.IsDir() {
						cwd = ""
					}
				}
			}
		}
		scopes = append(scopes, save)
		return true
	})
	return err
}

func positional(args []string) []string {
	var paths []string
	for j, a := range args {
		if a == "--" {
			return append(paths, args[j+1:]...)
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			paths = append(paths, a)
		}
	}
	return paths
}

func flag(args []string, short, long string) bool {
	for _, a := range args {
		if a == "--" {
			break
		}
		if strings.HasPrefix(a, "--") {
			if a == long || strings.HasPrefix(a, long+"=") {
				return true
			}
		} else if strings.HasPrefix(a, "-") && strings.ContainsAny(a, short) {
			return true
		}
	}
	return false
}

var (
	numericMode  = regexp.MustCompile(`^0?[0-7]?777$`)
	symbolicMode = regexp.MustCompile(`^([ugoa]*)[+=][rwxXst]*w[rwxXst]*$`)
)

// worldWritable reports modes that let every user write: 777 and symbolic
// clauses that add write for all or others (an empty who-list means all).
func worldWritable(mode string) bool {
	if numericMode.MatchString(mode) {
		return true
	}
	for _, clause := range strings.Split(mode, ",") {
		if m := symbolicMode.FindStringSubmatch(clause); m != nil && (m[1] == "" || strings.ContainsAny(m[1], "ao")) {
			return true
		}
	}
	return false
}

// modeOption returns the value of -m or --mode, or "" when absent.
func modeOption(args []string) string {
	for n, a := range args {
		switch {
		case a == "--":
			return ""
		case (a == "-m" || a == "--mode") && n+1 < len(args):
			return args[n+1]
		case strings.HasPrefix(a, "--mode="):
			return strings.TrimPrefix(a, "--mode=")
		case strings.HasPrefix(a, "-m") && !strings.HasPrefix(a, "--"):
			return a[2:]
		}
	}
	return ""
}

// Static hints in literal interpreter programs, not an attempt to evaluate arbitrary code.
var riskyScript = regexp.MustCompile(`\b(unlink(Sync)?|rm(Sync)?|rmdir(Sync)?|rmtree|remove|system|exec(Sync)?)\s*(\(|\s)`)

func (i *inspection) shell(source, cwd string, depth int) error {
	if depth > 8 {
		return errTarget
	}
	return walkShell(source, cwd, func(c command) error {
		if i.script != "" && depth == i.scriptBase {
			i.line = c.line
		}
		for _, dest := range c.redirects {
			if err := i.shellWrite(c.cwd, dest); err != nil {
				return err
			}
		}
		args := c.args
		indirect := func() {
			i.add(Ask, "script-indireto", "The script may change files or run commands that Bash inspection cannot verify.", c.head, c.cwd, source)
		}
		if c.stdinArgs && slices.Contains([]string{"rm", "rmdir", "unlink", "shred", "mv", "git", "tee", "cp", "sed", "truncate"}, c.head) {
			i.unknown("alvo-indireto")
			return nil
		}
		switch c.head {
		case "?":
			i.unknown("comando-dinamico")
		case "sudo", "doas", "su", "pkexec":
			i.add(Deny, "privilegio", "Privileged shell commands require secure_sudo.", c.head)
		case "pi", "ciel":
			if slices.Contains(args, "remove") || slices.Contains(args, "uninstall") {
				i.add(Deny, "autodefesa", "Agent-initiated package removal is blocked.", c.head)
			}
		case "eval":
			if slices.Contains(args, "") {
				return errTarget
			}
			return i.shell(strings.Join(args, " "), c.cwd, depth+1)
		case "bash", "sh", "dash", "zsh", "ksh":
			for j, arg := range args {
				if !strings.HasPrefix(arg, "-") || arg == "--" {
					break
				}
				if flag([]string{arg}, "c", "--command") {
					if j+1 >= len(args) || args[j+1] == "" {
						return errTarget
					}
					return i.shell(args[j+1], c.cwd, depth+1)
				}
			}
			if len(args) != 1 || args[0] != "--version" && args[0] != "--help" {
				return i.scriptFile(c, source, depth)
			}
		case "source", ".":
			indirect()
		case "python", "python3", "node", "nodejs", "perl", "ruby", "awk", "gawk", "mawk":
			for j, arg := range args {
				if strings.HasSuffix(c.head, "awk") || j > 0 && slices.Contains([]string{"-e", "-E", "-c", "--eval", "-p", "--print"}, args[j-1]) {
					if arg == "" || riskyScript.MatchString(arg) {
						indirect()
						break
					}
				}
			}
		case "git":
			return i.gitCommand(c)
		default:
			return i.files(c)
		}
		return nil
	})
}

// The largest script file read for inspection. A larger one asks for approval.
const maxScript = 256 << 10

// scriptFile inspects a script file run by a shell as if its text were typed
// in the call. `-n` only checks the syntax. Standard input, unknown options,
// unreadable or large files still ask. A step the policy cannot verify asks
// with its line; a forbidden step keeps its denial.
func (i *inspection) scriptFile(c command, source string, depth int) error {
	indirect := func(detail string, key ...string) {
		i.add(Ask, "script-indireto", "The script may change files or run commands that Bash inspection cannot verify.", detail, append([]string{c.head, c.cwd, source}, key...)...)
	}
	args, check := c.args, false
	for len(args) > 0 && strings.HasPrefix(args[0], "-") && args[0] != "-" {
		opt := args[0]
		args = args[1:]
		if opt == "--" {
			break
		}
		if strings.HasPrefix(opt, "--") || strings.Trim(opt[1:], "euxvn") != "" {
			indirect(c.head)
			return nil
		}
		check = check || strings.Contains(opt, "n")
	}
	if len(args) == 0 || args[0] == "" || c.cwd == "" {
		indirect(c.head)
		return nil
	}
	if check {
		return nil
	}
	name := args[0]
	path, err := canonical(c.cwd, name)
	if err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxScript {
		indirect(c.head + " " + name)
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		indirect(c.head + " " + name)
		return nil
	}
	// The content is part of the key: a refused script that changes is asked again.
	version := fmt.Sprintf("%x", sha256.Sum256(data))
	child := &inspection{ctx: i.ctx, Call: i.Call, project: i.project, homeProfile: i.homeProfile,
		gitPublish: i.gitPublish, script: name, scriptBase: depth + 1, lines: map[string]uint{}}
	// Show the step itself: the user judges the line, not its number.
	step := func(line uint) string {
		lines := strings.Split(string(data), "\n")
		if line == 0 || int(line) > len(lines) {
			return name
		}
		text := strings.TrimSpace(lines[line-1])
		if len(text) > 160 {
			text = text[:160] + "…"
		}
		return fmt.Sprintf("%s:%d · %s", name, line, text)
	}
	if err := child.shell(string(data), c.cwd, depth+1); err != nil {
		if i.ctx.Err() != nil {
			return err
		}
		indirect(step(child.line), version)
		return nil
	}
	i.gitPublish = child.gitPublish
	for _, f := range child.found {
		if f.Outcome == Deny && f.ReasonCode == Rewrite {
			indirect(step(child.lines[f.ID])+" · "+f.Reason, version, f.ID)
			continue
		}
		if !slices.ContainsFunc(i.found, func(g Finding) bool { return g.ID == f.ID }) {
			i.found = append(i.found, f)
		}
	}
	return nil
}

func (i *inspection) gitCommand(c command) error {
	args := c.args
	var hooks []string
	for len(args) > 0 && strings.HasPrefix(args[0], "-") {
		opt := args[0]
		args = args[1:]
		switch {
		case strings.HasPrefix(opt, "-C"), strings.HasPrefix(opt, "-c"):
			value := opt[2:]
			if value == "" {
				if len(args) == 0 {
					return errTarget
				}
				value, args = args[0], args[1:]
			}
			if opt[1] == 'C' {
				if value == "" {
					i.unknown("git-alvo-indireto")
					return nil
				}
				var err error
				c.cwd, err = canonical(c.cwd, value)
				if err != nil {
					return err
				}
			} else if strings.HasPrefix(strings.ToLower(value), "core.hookspath=") {
				hooks = append(hooks, value[len("core.hookspath="):])
			}
		case strings.HasPrefix(opt, "--git-dir"), strings.HasPrefix(opt, "--work-tree"):
			c.indirect = true
		}
	}
	if c.indirect || c.cwd == "" || len(args) > 0 && args[0] == "" {
		i.unknown("git-alvo-indireto")
		return nil
	}
	if len(args) == 0 {
		return nil
	}
	for _, value := range hooks {
		own, err := i.projectHooks(c.cwd, value)
		if err != nil {
			return err
		}
		c.skipHooks = c.skipHooks || !own
	}
	sub, rest := args[0], args[1:]
	action := append([]string{c.cwd}, args...)
	if c.skipHooks || flag(rest, "", "--no-verify") || sub == "commit" && flag(rest, "n", "--no-verify") ||
		sub == "config" && slices.ContainsFunc(rest, func(a string) bool { return strings.EqualFold(a, "core.hooksPath") }) && !configRead(rest) {
		active, err := i.gates(c.cwd)
		if err != nil {
			return err
		}
		if active {
			i.add(Review, "pular-portoes", "Run Git without skipping project hooks.", c.cwd, action...)
		}
	}
	switch sub {
	case "commit", "push":
		reason := "git-push"
		if sub == "commit" {
			// A plain commit only records prepared changes and is undone locally.
			// Rewriting the last commit or committing every tracked change asks.
			switch {
			case flag(rest, "", "--amend"):
				reason = "git-amend"
			case flag(rest, "a", "--all"):
				reason = "git-commit-all"
			default:
				return nil
			}
		}
		if i.gitPublish {
			i.addReason(Deny, "git-separado", Rewrite, "Run each Git commit or push in a separate tool call for individual approval.", c.cwd, action...)
			return nil
		}
		i.gitPublish = true
		return i.reviewGit(c.cwd, sub, reason, rest, action)
	case "rm":
		if flag(rest, "", "--pathspec-from-file") {
			return errTarget
		}
		for _, name := range positional(rest) {
			if strings.HasPrefix(name, ":") || strings.ContainsAny(name, "*?[") {
				return errTarget
			}
			if err := i.remove(c.cwd, name, false); err != nil {
				return err
			}
		}
	default:
		if mayDiscardWork(sub, rest) {
			i.addReason(Ask, "destrutivo", "git-discard", "Git may discard or remove local changes from the working tree.", c.cwd, action...)
			_, _, err := i.target(c.cwd, false)
			return err
		}
	}
	return nil
}

// configRead reports a git config call that only reads values.
func configRead(args []string) bool {
	if len(args) > 0 && (args[0] == "get" || args[0] == "list") {
		return true
	}
	if slices.ContainsFunc(args, func(a string) bool {
		return strings.HasPrefix(a, "--unset") || slices.Contains([]string{"--add", "--replace-all", "-e", "--edit"}, a)
	}) {
		return false
	}
	if slices.ContainsFunc(args, func(a string) bool { return a == "-l" || a == "--list" || strings.HasPrefix(a, "--get") }) {
		return true
	}
	return len(positional(args)) == 1
}

func mayDiscardWork(sub string, args []string) bool {
	switch sub {
	case "reset":
		return flag(args, "", "--hard")
	case "clean":
		return flag(args, "f", "--force")
	case "checkout":
		return flag(args, "f", "--force") || flag(args, "", "--pathspec-from-file") ||
			slices.Contains(args, "--") || slices.Contains(args, ".")
	case "restore":
		return !flag(args, "S", "--staged") || flag(args, "W", "--worktree")
	case "stash":
		return len(args) == 0 || !slices.Contains([]string{"list", "show", "create"}, args[0])
	}
	return false
}

func (i *inspection) shellWrite(cwd, path string) error {
	if path == "" || cwd == "" || strings.ContainsAny(path, "*?[") {
		i.unknown("escrita-alvo-dinamico")
		return nil
	}
	return i.write(cwd, path)
}

func (i *inspection) files(c command) error {
	args := c.args
	pos := positional(args)
	var deletes, writes []string
	recursive := flag(args, "rR", "--recursive")
	forced := recursive && flag(args, "f", "--force")
	gated := c.head == "rm" && recursive
	switch c.head {
	case "chmod":
		gated = len(pos) > 0 && worldWritable(pos[0])
	case "install", "mkdir":
		gated = worldWritable(modeOption(args))
	}
	if i.PermissionGate && i.Tool == "bash" && gated {
		i.add(Ask, "permission-gate", "Confirm recursive removal or permission change.", c.head, append([]string{c.cwd, c.head}, args...)...)
	}
	destructive := strings.HasPrefix(c.head, "mkfs.") || c.head == "mkfs"
	switch c.head {
	case "rm", "rmdir", "unlink", "shred":
		deletes = pos
		destructive = c.head == "shred"
	case "find":
		for n, a := range args {
			if (a == "-exec" || a == "-execdir") && n+1 < len(args) &&
				slices.Contains([]string{"sh", "bash", "dash", "zsh", "ksh"}, filepath.Base(args[n+1])) {
				i.addReason(Ask, "script-indireto", "find-shell", "find will run a shell for matching paths.", c.head, c.cwd, i.Command)
			}
			if a == "-delete" || (a == "-exec" || a == "-execdir") && n+1 < len(args) &&
				slices.Contains([]string{"rm", "unlink", "shred", "rmdir"}, filepath.Base(args[n+1])) {
				for _, root := range args {
					if strings.HasPrefix(root, "-") || root == "!" || root == "(" {
						break
					}
					deletes = append(deletes, root)
				}
				if len(deletes) == 0 {
					deletes = []string{"."}
				}
				forced = true
				break
			}
		}
	case "tee", "truncate", "touch":
		writes = pos
	case "sed":
		if flag(args, "i", "--in-place") && len(pos) > 0 {
			writes = pos[1:]
			if flag(args, "ef", "--expression") || flag(args, "", "--file") {
				writes = pos
			}
		}
	case "rsync":
		destructive = slices.ContainsFunc(args, func(a string) bool { return a == "--delete" || strings.HasPrefix(a, "--delete-") })
		if len(pos) >= 2 {
			writes = []string{pos[len(pos)-1]}
		}
	case "tar":
		if flag(args, "x", "--extract") || flag(args, "", "--get") || len(args) > 0 && !strings.HasPrefix(args[0], "-") && strings.Contains(args[0], "x") {
			for n, arg := range args {
				switch {
				case arg == "-C" || arg == "--directory":
					if n+1 == len(args) {
						return errTarget
					}
					writes = append(writes, args[n+1])
				case strings.HasPrefix(arg, "--directory="):
					writes = append(writes, strings.TrimPrefix(arg, "--directory="))
				case strings.HasPrefix(arg, "-C"):
					writes = append(writes, arg[2:])
				}
			}
			if len(writes) == 0 {
				writes = []string{"."}
			}
		}
	case "mv", "cp", "install", "ln":
		if flag(args, "t", "--target-directory") {
			i.addReason(Deny, "target-directory", Rewrite, "Cannot verify -t/--target-directory. Put the existing destination directory last, after all explicit sources. Preserve overwrite safeguards.", c.head, c.head)
			return nil
		}
		if len(pos) >= 2 {
			dest, err := canonical(c.cwd, pos[len(pos)-1])
			if err != nil {
				return err
			}
			writes = []string{dest}
			if info, err := os.Stat(dest); err == nil && info.IsDir() {
				for _, src := range pos[:len(pos)-1] {
					writes = append(writes, filepath.Join(dest, filepath.Base(src)))
				}
			}
			if c.head == "mv" {
				for _, src := range pos[:len(pos)-1] {
					path, err := canonical(c.cwd, src)
					if err != nil {
						return err
					}
					root, outside, err := i.target(path, true)
					if err != nil {
						return err
					}
					if outside || root != "" && !inside(dest, root) {
						deletes = append(deletes, src)
					}
				}
			}
		}
	case "dd":
		for _, a := range args {
			if a == "" {
				return errTarget
			}
			if path, ok := strings.CutPrefix(a, "of="); ok {
				writes = append(writes, path)
				destructive = true
			}
		}
	case "wipefs", "fdisk", "parted":
		destructive = true
	case "chmod", "chown":
		destructive = slices.Contains(pos, "777") || slices.Contains(pos, "0777")
	}
	if destructive {
		i.add(Ask, "destrutivo", "Potentially irreversible operation.", c.head, append([]string{c.cwd, c.head}, args...)...)
	}
	for _, name := range deletes {
		if strings.ContainsAny(name, "*?[") {
			if c.cwd == "" || filepath.IsAbs(name) || strings.ContainsAny(filepath.Dir(name), "*?[") {
				return errTarget
			}
			matches, err := filepath.Glob(filepath.Join(c.cwd, name))
			if err != nil || len(matches) == 0 || len(matches) > 64 {
				return errTarget
			}
			for _, match := range matches {
				if err := i.remove(c.cwd, match, forced); err != nil {
					return err
				}
			}
		} else if err := i.remove(c.cwd, name, forced); err != nil {
			return err
		}
	}
	for _, path := range writes {
		if err := i.shellWrite(c.cwd, path); err != nil {
			return err
		}
	}
	return nil
}

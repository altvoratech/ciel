package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRuntimeManifest(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CIEL_PACKAGE_DIR", dir)
	for _, tc := range []struct {
		name, cli, rpc string
		valid          bool
	}{
		{"ciel", "dist/terminal.js", "./dist/custom.js", true},
		{"pi", "dist/terminal.js", "./dist/custom.js", false},
		{"ciel", "dist/terminal.js", "../other.js", false},
		{"ciel", "dist/terminal.js", "", false},
		{"ciel", "../other.js", "./dist/custom.js", false},
		{"ciel", "", "./dist/custom.js", false},
	} {
		data := `{"version":"1.0.0","piConfig":{"name":"` + tc.name + `"},"bin":{"ciel":"` + tc.cli + `"},"exports":{"./rpc-entry":{"import":"` + tc.rpc + `"}}}`
		if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		runtime, err := LoadRuntime()
		if (err == nil) != tc.valid || tc.valid && (runtime.Version != "1.0.0" ||
			runtime.CLIEntry != filepath.Join(dir, tc.cli) || runtime.RPCEntry != filepath.Join(dir, tc.rpc)) {
			t.Fatalf("%+v: runtime=%+v, erro=%v", tc, runtime, err)
		}
	}
}

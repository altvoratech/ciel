// Package config localiza o runtime do checkout. O próprio Ciel resolve o perfil.
package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

type Runtime struct {
	Version  string
	CLIEntry string
	RPCEntry string
}

// LoadRuntime lê o mesmo manifesto usado pelo build e pelo smoke test.
func LoadRuntime() (Runtime, error) {
	dir := os.Getenv("CIEL_PACKAGE_DIR")
	if dir == "" {
		// O projeto aberto pode ter seu próprio packages/coding-agent. Nunca
		// procure o código a executar a partir do diretório de trabalho.
		exe, err := os.Executable()
		if err != nil {
			return Runtime{}, err
		}
		exe, err = filepath.EvalSymlinks(exe)
		if err != nil {
			return Runtime{}, err
		}
		dir = filepath.Join(filepath.Dir(exe), "..", "packages", "coding-agent")
	} else if !filepath.IsAbs(dir) {
		return Runtime{}, fmt.Errorf("CIEL_PACKAGE_DIR deve ser absoluto")
	}
	path := filepath.Join(dir, "package.json")
	data, err := os.ReadFile(path)
	if err != nil {
		return Runtime{}, fmt.Errorf("execute npm run build:native ou defina CIEL_PACKAGE_DIR: %w", err)
	}
	var manifest struct {
		Version string `json:"version"`
		Bin     struct {
			Ciel string `json:"ciel"`
		} `json:"bin"`
		Exports struct {
			RPC struct {
				Import string `json:"import"`
			} `json:"./rpc-entry"`
		} `json:"exports"`
		PiConfig struct {
			Name string `json:"name"`
		} `json:"piConfig"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return Runtime{}, fmt.Errorf("%s: %w", path, err)
	}
	cli, rpc := manifest.Bin.Ciel, manifest.Exports.RPC.Import
	if manifest.PiConfig.Name != "ciel" || manifest.Version == "" || !filepath.IsLocal(cli) || !filepath.IsLocal(rpc) {
		return Runtime{}, fmt.Errorf("manifesto do Ciel inválido: %s", path)
	}
	return Runtime{Version: manifest.Version, CLIEntry: filepath.Join(dir, cli), RPCEntry: filepath.Join(dir, rpc)}, nil
}

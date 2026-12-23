//go:build unix

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// O Node assume o terminal e recebe os sinais diretamente, com o mesmo PID.
func launchCLI(entry string, args []string) error {
	node, err := exec.LookPath("node")
	if err != nil {
		return err
	}
	return syscall.Exec(node, append([]string{"node", entry}, args...), os.Environ())
}

//go:build unix

package rpc

import (
	"os/exec"
	"syscall"
)

// Ctrl+C deve chegar ao Go, que envia abort antes de fechar o RPC.
func isolateSignals(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

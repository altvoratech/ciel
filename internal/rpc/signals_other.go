//go:build !unix

package rpc

import "os/exec"

func isolateSignals(cmd *exec.Cmd) {}
